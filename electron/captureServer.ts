// ============================================================
// 抓包代理内核 —— http-mitm-proxy 封装
// - HTTP/HTTPS 会话记录（请求/响应/耗时/大小），环形缓冲
// - CA 根证书首启生成到 caDir（渲染端引导页引导用户信任）
// - 附带"引导门户" HTTP 服务：局域网内提供 ca.pem 下载 + 信息接口
// - 剥掉 accept-encoding，让响应体以未压缩形态流过，便于解码展示
// ============================================================
import { EventEmitter } from "events";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { Proxy } from "http-mitm-proxy";
import { MAX_SESSIONS, type CaptureSession, type ProxyStatus } from "../shared/capture";
import { ensureCa, getLeafPems, leafPaths, type CaMaterial } from "./ca";

/** 单侧 body 上限，超出截断（base64 记录） */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

interface PendingSession {
  session: CaptureSession;
  reqChunks: Buffer[];
  resChunks: Buffer[];
  reqTruncated: boolean;
  resTruncated: boolean;
  gotResponseStart: boolean;
}

export class CaptureServer extends EventEmitter {
  private proxy: Proxy | null = null;
  private portal: http.Server | null = null;
  private pending = new Map<unknown, PendingSession>();
  private sessions: CaptureSession[] = [];
  private paused = false;
  private seq = 0;
  private caDir = "";
  private ownCa: CaMaterial | null = null;
  private port = 0;
  private portalPort = 0;

  getSessions(): CaptureSession[] {
    return this.sessions;
  }

  clearSessions(): void {
    this.sessions = [];
    this.emitChanged();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.emitChanged();
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** 启动代理 + 门户；port 被占用时向 owner 返回错误 */
  async start(preferredPort: number, caDir: string): Promise<void> {
    this.caDir = caDir;
    fs.mkdirSync(caDir, { recursive: true });

    this.proxy = new Proxy();
    this.proxy.onRequest((ctx, callback) => {
      this.handleRequest(ctx);
      callback();
    });
    this.proxy.onError((ctx, err) => {
      this.handleError(ctx, err);
    });

    // 自管 CA：带 SKI/AKI/SAN 全套扩展，OpenSSL 3.x / iOS ATS 才收
    this.ownCa = ensureCa(caDir);

    // 必须显式 0.0.0.0：库默认绑 localhost，手机从局域网根本连不上
    this.proxy.listen({ port: preferredPort, host: "0.0.0.0", sslCaDir: caDir, keepAlive: true });

    // 接管动态证书签发：叶子证书由自管 CA 签发。
    // Required 提供路径（getLeafPems 命中缓存后零磁盘 IO）；文件缺失时 Missing 兜底签发并落盘。
    this.proxy.onCertificateRequired = (hostname, callback) => {
      const { keyPath, crtPath } = leafPaths(this.ownCa!.caDir, hostname);
      callback(null, { keyFile: keyPath, certFile: crtPath, hosts: [hostname] });
    };
    this.proxy.onCertificateMissing = (ctx, files, callback) => {
      const hosts = files.hosts ?? [ctx.hostname];
      const pems = getLeafPems(this.ownCa!.caDir, hosts[0] ?? "unknown");
      callback(null, { keyFileData: pems.keyPem, certFileData: pems.crtPem, hosts });
    };
    this.port = preferredPort;

    this.portal = http.createServer((req, res) => this.handlePortal(req, res));
    // 固定占用 preferredPort + 1：用户在手机上排查时端口号有规律可循
    const portalPort = preferredPort + 1;
    await new Promise<void>((resolve, reject) => {
      this.portal!.once("error", reject);
      this.portal!.listen(portalPort, "0.0.0.0", () => {
        this.portalPort = (this.portal!.address() as { port: number }).port;
        this.portal!.off("error", reject);
        resolve();
      });
    });

    this.emitChanged();
  }

  stop(): void {
    try {
      this.proxy?.close();
    } catch {
      /* ignore */
    }
    try {
      this.portal?.close();
    } catch {
      /* ignore */
    }
    this.proxy = null;
    this.portal = null;
    this.emitChanged();
  }

  buildStatus(error: string | null = null): ProxyStatus {
    const lan = this.lanAddresses();
    const primary = lan[0] ?? "127.0.0.1";
    const caPath = this.ownCa?.caPemPath ?? path.join(this.caDir, "certs", "ca.pem");
    return {
      running: this.proxy !== null,
      port: this.port,
      portalPort: this.portalPort,
      lanAddresses: lan,
      caPath,
      caUrl: `http://${primary}:${this.portalPort}/ca.pem`,
      paused: this.paused,
      error,
    };
  }

  // —— 门户（局域网 HTTP 服务） ——

  private handlePortal(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = req.url ?? "/";
    if (url === "/ca.pem" || url.startsWith("/ca.pem?")) {
      const caFile = this.ownCa?.caPemPath ?? path.join(this.caDir, "certs", "ca.pem");
      if (!fs.existsSync(caFile)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("CA certificate not found");
        return;
      }
      const buf = fs.readFileSync(caFile);
      res.writeHead(200, {
        "content-type": "application/x-x509-ca-cert",
        "content-disposition": 'attachment; filename="even-capture-ca.pem"',
        "content-length": String(buf.length),
      });
      res.end(buf);
      return;
    }

    if (url === "/info" || url.startsWith("/info?")) {
      // 门户暴露在局域网内，只回必要字段，不泄漏 caPath 等本机路径
      const st = this.buildStatus();
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          running: st.running,
          port: st.port,
          portalPort: st.portalPort,
          lanAddresses: st.lanAddresses,
          caUrl: st.caUrl,
          paused: st.paused,
        }),
      );
      return;
    }

    // 手机浏览器打开根路径：给一个最小可用页（装证书 + 代理参数一目了然）
    const st = this.buildStatus();
    const host = st.lanAddresses[0] ?? "127.0.0.1";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>Even Capture 证书下载</title>` +
        `<style>body{font-family:-apple-system,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;line-height:1.7}` +
        `code{background:#f1f3f5;padding:2px 6px;border-radius:4px}a.btn{display:block;text-align:center;background:#e0484f;color:#fff;` +
        `padding:14px;border-radius:10px;text-decoration:none;font-size:16px;font-weight:600}</style></head><body>` +
        `<h2>Even Capture</h2>` +
        `<p><a class="btn" href="/ca.pem">① 下载并安装 CA 证书</a></p>` +
        `<p>② Wi-Fi 代理 → 手动：<br>服务器 <code>${host}</code> 端口 <code>${st.port}</code></p>` +
        `<p style="color:#888">③ iOS 记得到「通用 → 关于本机 → 证书信任设置」里开启信任；Android 7+ 部分应用因系统策略抓不到属正常。</p>` +
        `</body></html>`,
    );
  }

  // —— 会话采集 ——

  private handleRequest(ctx: import("http-mitm-proxy").ProxyContext): void {
    if (this.paused) return;

    const cliReq = ctx.clientToProxyRequest;
    const startedAt = Date.now();
    const id = `s${Date.now().toString(36)}-${++this.seq}`;

    // 未压缩直通：响应体不经过 gzip，解码展示省一道解压
    cliReq.headers["accept-encoding"] = "identity";

    const rawUrl = cliReq.url ?? "/";
    const hostHeader = cliReq.headers.host ?? "";
    const scheme = ctx.isHttps ? "https" : "http";
    let host = hostHeader;
    let p = rawUrl;
    try {
      const parsed = new URL(rawUrl, `${scheme}://${hostHeader || "unknown"}`);
      host = parsed.host;
      p = parsed.pathname + parsed.search;
    } catch {
      /* 保留原始值 */
    }

    const pending: PendingSession = {
      session: {
        id,
        startedAt,
        durationMs: null,
        method: (cliReq.method ?? "GET").toUpperCase(),
        url: `${scheme}://${host}${p}`,
        host,
        path: p,
        protocol: scheme,
        requestHeaders: { ...cliReq.headers } as Record<string, string>,
        requestBody: null,
        requestBodyTruncated: false,
        responseStatus: null,
        responseStatusText: null,
        responseHeaders: {},
        responseBody: null,
        responseBodyTruncated: false,
        error: null,
        clientIP: ctx.clientToProxyRequest.socket?.remoteAddress ?? null,
      },
      reqChunks: [],
      resChunks: [],
      reqTruncated: false,
      resTruncated: false,
      gotResponseStart: false,
    };
    this.pending.set(ctx, pending);

    ctx.onRequestData((_c, chunk, callback) => {
      if (pending.reqChunks.reduce((n, b) => n + b.length, 0) < MAX_BODY_BYTES) {
        pending.reqChunks.push(chunk);
      } else {
        pending.reqTruncated = true;
      }
      callback(null, chunk);
    });

    ctx.onRequestEnd((_c, callback) => {
      pending.session.requestBody = joinBuffers(pending.reqChunks);
      callback();
    });

    ctx.onResponse((_c, callback) => {
      pending.gotResponseStart = true;
      const res = ctx.serverToProxyResponse;
      if (res) {
        pending.session.responseStatus = res.statusCode ?? 0;
        pending.session.responseStatusText = res.statusMessage ?? "";
        pending.session.responseHeaders = { ...res.headers } as Record<string, string>;
      }
      callback(null, null);
    });

    ctx.onResponseData((_c, chunk, callback) => {
      if (pending.resChunks.reduce((n, b) => n + b.length, 0) < MAX_BODY_BYTES) {
        pending.resChunks.push(chunk);
      } else {
        pending.resTruncated = true;
      }
      callback(null, chunk);
    });

    ctx.onResponseEnd((_c, callback) => {
      pending.session.responseBody = joinBuffers(pending.resChunks);
      pending.session.responseBodyTruncated = pending.resTruncated;
      pending.session.requestBodyTruncated = pending.reqTruncated;
      pending.session.durationMs = Date.now() - startedAt;
      this.sessions.push(pending.session);
      if (this.sessions.length > MAX_SESSIONS) {
        this.sessions.splice(0, this.sessions.length - MAX_SESSIONS);
      }
      // 已在 handleRequest 里以 pending 态 push 过（session:new），这里用 update 覆盖，
      // 否则渲染端会重复追加同一条会话
      this.pending.delete(ctx);
      this.emit("session:update", pending.session);
      this.emitChanged();
      callback();
    });

    // 先以 pending 态入列，完成后经 session:update 收尾
    this.emit("session:new", pending.session);
  }

  private handleError(ctx: import("http-mitm-proxy").ProxyContext | null, err: Error & { code?: string }): void {
    const pending = ctx ? this.pending.get(ctx) : undefined;
    if (pending) {
      // 请求中断：一律终态收尾，避免渲染端残留永久 pending 的僵尸行与 pending Map 内存泄漏
      pending.session.error =
        err.code === "ECONNRESET" || err.code === "ERR_STREAM_PREMATURE_CLOSE"
          ? "连接被对端中断（未完成）"
          : err.message ?? String(err);
      pending.session.durationMs = Date.now() - pending.session.startedAt;
      if (pending.reqChunks.length > 0 && pending.session.requestBody === null) {
        pending.session.requestBody = joinBuffers(pending.reqChunks);
        pending.session.requestBodyTruncated = pending.reqTruncated;
      }
      // 响应已开始但未读完：保留已收到的部分体
      if (pending.gotResponseStart && pending.resChunks.length > 0 && pending.session.responseBody === null) {
        pending.session.responseBody = joinBuffers(pending.resChunks);
        pending.session.responseBodyTruncated = true;
      }
      this.sessions.push(pending.session);
      if (this.sessions.length > MAX_SESSIONS) {
        this.sessions.splice(0, this.sessions.length - MAX_SESSIONS);
      }
      this.pending.delete(ctx);
      this.emit("session:update", pending.session);
      this.emitChanged();
      return;
    }
    // 无关联会话的连接噪音（空闲 keep-alive 被重置、上游拒连/超时）不触发状态刷新
    if (
      err.code !== "ECONNRESET" &&
      err.code !== "ERR_STREAM_PREMATURE_CLOSE" &&
      err.code !== "ECONNREFUSED" &&
      err.code !== "ETIMEDOUT"
    ) {
      this.emitChanged();
    }
  }

  private emitChanged(): void {
    this.emit("status", this.buildStatus());
  }

  private lanAddresses(): string[] {
    const result: string[] = [];
    const ifs = os.networkInterfaces();
    for (const list of Object.values(ifs)) {
      for (const addr of list ?? []) {
        if (addr.family === "IPv4" && !addr.internal) {
          result.push(addr.address);
        }
      }
    }
    return result;
  }
}

function joinBuffers(chunks: Buffer[]): string {
  if (chunks.length === 0) return "";
  return Buffer.concat(chunks).toString("base64");
}
