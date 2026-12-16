// ============================================================
// 抓包代理内核 —— http-mitm-proxy 封装
// - HTTP/HTTPS/WebSocket 会话记录（请求/响应/帧流/耗时/大小），环形缓冲
// - CA 根证书首启生成到 caDir（渲染端引导页引导用户信任）
// - 附带"引导门户" HTTP 服务：局域网提供 ca.pem 下载 + /ping 连通性检查
// - 剥掉 accept-encoding，让响应体以未压缩形态流过，便于解码展示
// - 抓包范围（include/exclude）· 请求重放 · 重写规则 · 限速 · 上游代理链
// - 断点：请求/响应挂起 → 渲染端裁决（放行/改包/中止）
// - 会话 JSONL 按天持久化（重启恢复最近会话 + 历史回看）
// ============================================================
import { EventEmitter } from "events";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as os from "os";
import * as path from "path";
import { Proxy } from "http-mitm-proxy";
import {
  MAX_SESSIONS,
  MAX_WS_FRAMES,
  type BreakpointHold,
  type BreakpointReleasePayload,
  type BreakpointSetting,
  type CaptureSession,
  type HistoryDay,
  type ProxyClient,
  type ProxyStatus,
  type ReplayResult,
  type RewriteRule,
  type ScopeSetting,
  type ThrottleSetting,
  type UpstreamProxySetting,
  type WsFrame,
} from "../shared/capture";
import { ensureCa, getLeafPems, leafPaths, type CaMaterial } from "./ca";
import { hostMatchesAny } from "../shared/hostMatch";
import { SessionStore } from "./sessionStore";
import { TunnelThroughUpstreamAgent } from "./upstreamAgent";

/** 单侧 body 上限，超出截断（base64 记录） */
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** 重放超时 */
const REPLAY_TIMEOUT_MS = 30_000;
/** WebSocket 帧流的节流刷新间隔 */
const WS_UPDATE_INTERVAL_MS = 400;
/** buildStatus 返回的设备列表上限 */
const MAX_CLIENTS = 20;

interface PendingSession {
  session: CaptureSession;
  reqChunks: Buffer[];
  resChunks: Buffer[];
  reqTruncated: boolean;
  resTruncated: boolean;
  gotResponseStart: boolean;
}

interface WsRecord {
  session: CaptureSession;
  frames: WsFrame[];
  updateTimer: NodeJS.Timeout | null;
  finalized: boolean;
}

/** 请求断点：挂起期间客户端 body 已被我们消费，放行时手动注入到源站请求 */
interface RequestHold {
  id: string;
  phase: "request";
  ctx: import("http-mitm-proxy").ProxyContext;
  pending: PendingSession;
  req: http.IncomingMessage;
  releaseRequest: () => void;
  chunks: Buffer[];
  bytes: number;
  truncated: boolean;
}

/** 响应断点：消费完整响应后挂起，放行时按裁决改写并手动写给客户端 */
interface ResponseHold {
  id: string;
  phase: "response";
  ctx: import("http-mitm-proxy").ProxyContext;
  pending: PendingSession;
  res: http.IncomingMessage;
  respCallback: () => void;
  chunks: Buffer[];
  bytes: number;
  truncated: boolean;
}

type Hold = RequestHold | ResponseHold;

/** 响应管道状态：直通 / 缓冲改写（重写规则）/ 断点挂起 */
interface ResponsePipeline {
  mode: "passthrough" | "buffer" | "hold";
  resRef: http.IncomingMessage | null;
  /** 缓冲改写模式挂起的 data 回调队列（flush 时按序放行） */
  dataCallbacks: Array<(err: unknown, chunk: Buffer) => void>;
  chunks: Buffer[];
  bytes: number;
  truncated: boolean;
  holdId?: string;
}

export class CaptureServer extends EventEmitter {
  private proxy: Proxy | null = null;
  private portal: http.Server | null = null;
  private pending = new Map<unknown, PendingSession>();
  private wsRecords = new Map<unknown, WsRecord>();
  private holds = new Map<string, Hold>();
  private sessions: CaptureSession[] = [];
  private store = new SessionStore();
  private paused = false;
  private seq = 0;
  private caDir = "";
  private ownCa: CaMaterial | null = null;
  private port = 0;
  private portalPort = 0;
  private clients = new Map<string, ProxyClient>();
  private scope: ScopeSetting = { include: [], exclude: [] };
  private rewriteRules: RewriteRule[] = [];
  private throttle: ThrottleSetting = { enabled: false, latencyMs: 0, bandwidthKBps: 0 };
  private upstream: UpstreamProxySetting | null = null;
  private breakpoints: BreakpointSetting = { enabled: false, request: false, response: false };
  private defaultAgents: { http: unknown; https: unknown } | null = null;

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

  setPersistenceDir(dir: string): void {
    this.store.setDir(dir);
  }

  setScope(scope: ScopeSetting): void {
    this.scope = scope;
  }

  setRewriteRules(rules: RewriteRule[]): void {
    this.rewriteRules = rules;
  }

  setThrottle(setting: ThrottleSetting): void {
    this.throttle = setting;
  }

  setBreakpoints(setting: BreakpointSetting): void {
    this.breakpoints = setting;
    if (!setting.enabled) {
      // 关闭断点时放行全部挂起中的连接，避免客户端永久卡死
      for (const id of [...this.holds.keys()]) {
        this.releaseBreakpoint({ id, action: "resume" });
      }
    }
  }

  setUpstreamProxy(setting: UpstreamProxySetting): void {
    this.upstream = setting.enabled ? setting : null;
    if (!this.proxy) return;
    const proxyAny = this.proxy as unknown as {
      httpAgent: unknown;
      httpsAgent: unknown;
    };
    if (!this.defaultAgents) {
      this.defaultAgents = { http: proxyAny.httpAgent, https: proxyAny.httpsAgent };
    }
    if (this.upstream) {
      // https/wss 目标经自定义 agent 隧道；明文 http 在请求时重写目标为上游
      proxyAny.httpsAgent = new TunnelThroughUpstreamAgent(this.upstream);
    } else {
      proxyAny.httpsAgent = this.defaultAgents.https;
    }
  }

  // —— 持久化 / 历史 ——

  getRecentSessions(): CaptureSession[] {
    return this.store.loadRecent();
  }

  listHistoryDays(): HistoryDay[] {
    return this.store.listDays();
  }

  loadHistoryDay(day: string): void {
    const sessions = this.store.loadDay(day);
    this.emit("history:loaded", sessions);
  }

  // —— 请求重放 ——

  async replay(s: CaptureSession): Promise<ReplayResult> {
    const seq = ++this.seq;
    const id = this.nextId(seq);
    const startedAt = Date.now();
    let url: URL;
    try {
      url = new URL(s.url);
    } catch {
      return { ok: false, detail: `URL 无法解析：${s.url}` };
    }

    const headers: Record<string, string> = { ...s.requestHeaders };
    delete headers.host;
    delete headers["content-length"];
    headers["accept-encoding"] = "identity";
    const body = s.requestBody ? Buffer.from(s.requestBody, "base64") : null;
    if (body && body.length > 0) headers["content-length"] = String(body.length);

    try {
      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const requester = url.protocol === "https:" ? https : http;
        const req = requester.request(
          url,
          { method: s.method, headers },
          (r) => resolve(r),
        );
        req.setTimeout(REPLAY_TIMEOUT_MS, () => req.destroy(new Error(`重放超时（${REPLAY_TIMEOUT_MS / 1000}s）`)));
        req.on("error", reject);
        if (body && body.length > 0) req.write(body);
        req.end();
      });

      const chunks: Buffer[] = [];
      let bytes = 0;
      let truncated = false;
      for await (const chunk of res) {
        if (bytes < MAX_BODY_BYTES) {
          const buf = chunk as Buffer;
          chunks.push(buf);
          bytes += buf.length;
        } else {
          truncated = true;
        }
      }

      const session: CaptureSession = {
        ...s,
        id,
        seq,
        startedAt,
        durationMs: Date.now() - startedAt,
        requestHeaders: headers,
        requestBodyTruncated: false,
        responseStatus: res.statusCode ?? 0,
        responseStatusText: res.statusMessage ?? "",
        responseHeaders: { ...res.headers } as Record<string, string>,
        responseBody: joinBuffers(chunks),
        responseBodyTruncated: truncated,
        error: null,
        replay: true,
        wsFrames: undefined,
      };
      this.commitSession(session);
      return { ok: true, detail: `重放完成：${res.statusCode}`, sessionId: id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const session: CaptureSession = {
        ...s,
        id,
        seq,
        startedAt,
        durationMs: Date.now() - startedAt,
        requestHeaders: headers,
        requestBodyTruncated: false,
        responseStatus: null,
        responseStatusText: null,
        responseHeaders: {},
        responseBody: null,
        responseBodyTruncated: false,
        error: `重放失败：${message}`,
        replay: true,
        wsFrames: undefined,
      };
      this.commitSession(session);
      return { ok: false, detail: `重放失败：${message}`, sessionId: id };
    }
  }

  // —— 断点 ——

  releaseBreakpoint(payload: BreakpointReleasePayload): void {
    const hold = this.holds.get(payload.id);
    if (!hold) return;
    this.holds.delete(payload.id);
    if (payload.action === "abort") {
      this.abortHold(hold);
      return;
    }
    if (hold.phase === "request") {
      this.resumeRequestHold(hold, payload);
    } else {
      this.resumeResponseHold(hold, payload);
    }
  }

  private abortHold(hold: Hold): void {
    try {
      const socket = hold.ctx.clientToProxyRequest?.socket;
      socket?.destroy();
    } catch {
      /* ignore */
    }
    this.pending.delete(hold.ctx);
    this.emitChanged();
  }

  private resumeRequestHold(hold: RequestHold, payload: BreakpointReleasePayload): void {
    const req = hold.req;
    if (payload.headers) {
      req.headers = { ...payload.headers } as typeof req.headers;
    }
    // body 已被我们消费，长度以实际暂存为准
    if (hold.bytes > 0 && req.headers["content-length"] !== undefined) {
      req.headers["content-length"] = String(hold.bytes);
    }
    // 记录侧：暂存数据转入采集缓冲
    this.drainChunks(hold.chunks, hold.pending.reqChunks, () => {
      hold.pending.reqTruncated = true;
    });
    hold.pending.session.requestBodyTruncated = hold.truncated || hold.pending.reqTruncated;
    hold.pending.session.requestBody = joinBuffers(hold.pending.reqChunks);

    // 放行库管道：创建到源站的请求（数据已被消费，需手动注入）
    hold.releaseRequest();

    setImmediate(() => {
      try {
        const serverReq = (hold.ctx as unknown as { proxyToServerRequest?: http.ClientRequest }).proxyToServerRequest;
        if (serverReq) {
          const body = Buffer.concat(hold.chunks);
          if (body.length > 0) serverReq.write(body);
          serverReq.end();
        }
      } catch {
        /* ignore */
      }
    });
    this.attachResponseHandlers(hold.ctx, hold.pending);
    this.emit("session:new", hold.pending.session);
    this.emitChanged();
  }

  private resumeResponseHold(hold: ResponseHold, payload: BreakpointReleasePayload): void {
    const res = hold.res;
    if (payload.status && res) res.statusCode = payload.status;
    if (payload.headers && res) {
      res.headers = { ...payload.headers } as typeof res.headers;
    }
    let body: Buffer;
    if (payload.bodyB64 !== undefined && payload.bodyB64 !== null) {
      body = Buffer.from(payload.bodyB64, "base64");
    } else {
      body = Buffer.concat(hold.chunks);
    }
    // body 可能被改写，长度不再与原 content-length 一致，交给库转为 chunked
    (hold.ctx as unknown as { responseContentPotentiallyModified?: boolean }).responseContentPotentiallyModified = true;

    // 记录侧
    const recordChunks = body.length > MAX_BODY_BYTES ? [body.subarray(0, MAX_BODY_BYTES)] : body.length > 0 ? [body] : [];
    hold.pending.resChunks = recordChunks;
    hold.pending.session.responseBody = joinBuffers(recordChunks);
    hold.pending.session.responseBodyTruncated = hold.truncated || body.length > MAX_BODY_BYTES;

    hold.respCallback();
    setImmediate(() => {
      try {
        const clientRes = (hold.ctx as unknown as { proxyToClientResponse?: http.ServerResponse }).proxyToClientResponse;
        if (clientRes) {
          if (body.length > 0) clientRes.write(body);
          clientRes.end();
        }
      } catch {
        /* ignore */
      }
    });
    hold.pending.session.durationMs = Date.now() - hold.pending.session.startedAt;
    this.commitSession(hold.pending.session);
    this.pending.delete(hold.ctx);
    this.emitChanged();
  }

  private buildHoldPayload(hold: Hold): BreakpointHold {
    const s = hold.pending.session;
    return {
      id: hold.id,
      phase: hold.phase,
      heldAt: Date.now(),
      session: s,
      requestHeaders: { ...s.requestHeaders },
      requestBodyB64: hold.phase === "request" ? s.requestBody : null,
      responseStatus: hold.phase === "response" ? s.responseStatus : null,
      responseStatusText: hold.phase === "response" ? s.responseStatusText : null,
      responseHeaders: hold.phase === "response" ? { ...s.responseHeaders } : {},
      responseBodyB64: hold.phase === "response" ? s.responseBody : null,
    };
  }

  // —— 启动 / 停止 ——

  /** 启动代理 + 门户；port 被占用时向 owner 返回错误 */
  async start(preferredPort: number, caDir: string): Promise<void> {
    this.caDir = caDir;
    fs.mkdirSync(caDir, { recursive: true });

    this.proxy = new Proxy();
    // 库的类型定义未包含 WebSocket 钩子，运行时实际存在
    const wsProxy = this.proxy as unknown as WsProxyHooks;
    this.proxy.onRequest((ctx, callback) => {
      this.handleRequest(ctx, callback);
    });
    this.proxy.onError((ctx, err) => {
      this.handleError(ctx, err);
    });
    wsProxy.onWebSocketConnection((ctx, callback) => {
      this.handleWsConnection(ctx, callback);
    });
    wsProxy.onWebSocketSend((ctx, data, flags, callback) => {
      this.recordWsFrame(ctx, "c2s", data, flags, callback);
    });
    wsProxy.onWebSocketMessage((ctx, data, flags, callback) => {
      this.recordWsFrame(ctx, "s2c", data, flags, callback);
    });
    wsProxy.onWebSocketClose((ctx, ...args: unknown[]) => {
      this.finalizeWs(ctx);
      const cb = args.find((a) => typeof a === "function") as (() => void) | undefined;
      cb?.();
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
    this.store.closeStream();
    this.emitChanged();
  }

  buildStatus(error: string | null = null): ProxyStatus {
    const lan = this.lanAddresses();
    const primary = lan[0] ?? "127.0.0.1";
    const caPath = this.ownCa?.caPemPath ?? path.join(this.caDir, "certs", "ca.pem");
    const clients = [...this.clients.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_CLIENTS);
    return {
      running: this.proxy !== null,
      port: this.port,
      portalPort: this.portalPort,
      lanAddresses: lan,
      caPath,
      caUrl: `http://${primary}:${this.portalPort}/ca.pem`,
      paused: this.paused,
      error,
      clients,
    };
  }

  // —— 门户（局域网 HTTP 服务） ——

  private handlePortal(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.touchClient(req.socket.remoteAddress, "portal");
    const url = req.url ?? "/";
    if (url === "/ping" || url.startsWith("/ping?")) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("pong");
      return;
    }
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
        `<p><a href="/ping">连通性自测：点我显示 pong 即代理已生效</a></p>` +
        `<p style="color:#888">③ iOS 记得到「通用 → 关于本机 → 证书信任设置」里开启信任；Android 7+ 部分应用因系统策略抓不到属正常。</p>` +
        `</body></html>`,
    );
  }

  // —— 会话采集 ——

  private handleRequest(ctx: import("http-mitm-proxy").ProxyContext, callback: () => void): void {
    const cliReq = ctx.clientToProxyRequest;
    const rawUrl = cliReq.url ?? "/";
    const hostHeader = cliReq.headers.host ?? "";
    const scheme = ctx.isHttps ? "https" : "http";
    const first = this.resolveUrl(rawUrl, hostHeader, scheme);

    // 不记录的流量直接放行（暂停 / 抓包范围外）
    if (this.paused || !this.scopeAllows(first.host)) {
      callback();
      return;
    }

    // 未压缩直通：响应体不经过 gzip，解码展示省一道解压
    cliReq.headers["accept-encoding"] = "identity";

    // 重写规则（请求阶段）：redirect 改写路径
    const reqRule = this.matchRule(first.host, first.path, (cliReq.method ?? "GET").toUpperCase());
    if (reqRule?.action.type === "redirect" && reqRule.action.value) {
      try {
        const u = new URL(rawUrl.startsWith("http") ? rawUrl : `${scheme}://${hostHeader}${rawUrl}`);
        const target = new URL(reqRule.action.value, u);
        u.pathname = target.pathname;
        u.search = target.search;
        cliReq.url = /^https?:\/\//i.test(rawUrl) ? u.toString() : u.pathname + u.search;
      } catch {
        /* 改写失败保持原样 */
      }
    }

    // 上游代理链：明文 http 目标改写为「请求上游 + 绝对 URI」（https 走隧道 agent）
    if (this.upstream && !ctx.isSSL && ctx.proxyToServerRequestOptions) {
      const opts = ctx.proxyToServerRequestOptions as unknown as {
        path?: string;
        host?: string;
        port?: number;
      };
      const originPath = opts.path ?? "/";
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(originPath)) {
        opts.path = `http://${opts.host}${opts.port === 80 ? "" : `:${opts.port}`}${originPath}`;
      }
      opts.host = this.upstream.host;
      opts.port = this.upstream.port;
    }

    const resolved = this.resolveUrl(cliReq.url ?? rawUrl, cliReq.headers.host ?? hostHeader, scheme);
    const startedAt = Date.now();
    const seq = ++this.seq;
    const id = this.nextId(seq);

    const pending: PendingSession = {
      session: {
        id,
        seq,
        startedAt,
        durationMs: null,
        method: (cliReq.method ?? "GET").toUpperCase(),
        url: `${scheme}://${resolved.host}${resolved.path}`,
        host: resolved.host,
        path: resolved.path,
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
        clientIP: cliReq.socket?.remoteAddress ?? null,
      },
      reqChunks: [],
      resChunks: [],
      reqTruncated: false,
      resTruncated: false,
      gotResponseStart: false,
    };
    this.pending.set(ctx, pending);
    this.touchClient(pending.session.clientIP, "capture");

    // 请求断点：延迟回调挂起整条请求（含 body 预览与改写）
    if (
      this.breakpoints.enabled &&
      this.breakpoints.request &&
      (!this.breakpoints.host || hostMatchesAny(resolved.host, [this.breakpoints.host]))
    ) {
      this.holdRequest(ctx, pending, callback);
      return;
    }

    callback();
    this.attachRequestHandlers(ctx, pending);
    this.attachResponseHandlers(ctx, pending);
    this.emit("session:new", pending.session);
  }

  private holdRequest(
    ctx: import("http-mitm-proxy").ProxyContext,
    pending: PendingSession,
    callback: () => void,
  ): void {
    const req = ctx.clientToProxyRequest;
    // 完整缓冲挂起的请求体：放行时要原样（或改写后）注入源站请求，
    // 任何字节丢失都会导致请求损坏；采集展示侧另有 2MB 截断标记
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) truncated = true;
    };
    const onEnd = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      const id = `h${Date.now().toString(36)}-${++this.seq}`;
      pending.session.requestBody = bytes > 0 ? Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString("base64") : "";
      pending.session.requestBodyTruncated = truncated || bytes > MAX_BODY_BYTES;
      const hold: RequestHold = {
        id,
        phase: "request",
        ctx,
        pending,
        req,
        releaseRequest: callback,
        chunks,
        bytes,
        truncated,
      };
      this.holds.set(id, hold);
      this.emit("breakpoint:hold", this.buildHoldPayload(hold));
      this.emitChanged();
    };
    req.on("data", onData);
    req.on("end", onEnd);
  }

  /** 采集请求体 chunk 并转发（限速不作用于请求方向） */
  private attachRequestHandlers(
    ctx: import("http-mitm-proxy").ProxyContext,
    pending: PendingSession,
  ): void {
    ctx.onRequestData((_c, chunk, callback) => {
      this.collectChunk(pending.reqChunks, chunk, () => {
        pending.reqTruncated = true;
      });
      callback(null, chunk);
    });

    ctx.onRequestEnd((_c, callback) => {
      pending.session.requestBody = joinBuffers(pending.reqChunks);
      pending.session.requestBodyTruncated = pending.reqTruncated;
      callback();
    });
  }

  private attachResponseHandlers(
    ctx: import("http-mitm-proxy").ProxyContext,
    pending: PendingSession,
  ): void {
    const pipeline: ResponsePipeline = {
      mode: "passthrough",
      resRef: null,
      dataCallbacks: [],
      chunks: [],
      bytes: 0,
      truncated: false,
    };

    ctx.onResponse((_c, callback) => {
      pending.gotResponseStart = true;
      const res = ctx.serverToProxyResponse;
      pipeline.resRef = res ?? null;
      if (res) {
        pending.session.responseStatus = res.statusCode ?? 0;
        pending.session.responseStatusText = res.statusMessage ?? "";
        pending.session.responseHeaders = { ...res.headers } as Record<string, string>;
      }

      const rule = this.matchRule(pending.session.host, pending.session.path, pending.session.method);
      if (rule) {
        // replaceStatus 在响应头发出前改写才生效
        if (rule.action.type === "replaceStatus" && rule.action.status && res) {
          res.statusCode = rule.action.status;
        }
        if (rule.action.type === "replaceBody" || rule.action.type === "delay") {
          pipeline.mode = "buffer";
          // replaceBody 会改变 body 长度：必须在响应头发出前告知库，
          // 否则原 content-length 与改写后长度不一致，客户端解析错乱
          if (rule.action.type === "replaceBody") {
            (ctx as unknown as { responseContentPotentiallyModified?: boolean }).responseContentPotentiallyModified = true;
          }
          callback(null, null);
          return;
        }
      }

      if (
        this.breakpoints.enabled &&
        this.breakpoints.response &&
        (!this.breakpoints.host || hostMatchesAny(pending.session.host, [this.breakpoints.host])) &&
        res
      ) {
        // 挂在响应头发出之前：状态/头可改；body 通过消费流预览
        const id = `h${Date.now().toString(36)}-${++this.seq}`;
        pipeline.mode = "hold";
        pipeline.holdId = id;
        const chunks: Buffer[] = [];
        let bytes = 0;
        let truncated = false;
        // 完整缓冲挂起的响应体：放行时要原样（或改写后）写给客户端
        const onData = (chunk: Buffer): void => {
          chunks.push(chunk);
          bytes += chunk.length;
          if (bytes > MAX_BODY_BYTES) truncated = true;
        };
        const onEnd = (): void => {
          res.off("data", onData);
          res.off("end", onEnd);
          pending.session.responseBody =
            bytes > 0 ? Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString("base64") : "";
          pending.session.responseBodyTruncated = truncated || bytes > MAX_BODY_BYTES;
          const hold: ResponseHold = {
            id,
            phase: "response",
            ctx,
            pending,
            res,
            respCallback: () => (callback as unknown as () => void)(),
            chunks,
            bytes,
            truncated,
          };
          this.holds.set(id, hold);
          this.emit("breakpoint:hold", this.buildHoldPayload(hold));
          this.emitChanged();
        };
        res.on("data", onData);
        res.on("end", onEnd);
        res.resume();
        return;
      }

      // 限速：附加固定延迟
      if (this.throttle.enabled && this.throttle.latencyMs > 0) {
        setTimeout(() => callback(null, null), this.throttle.latencyMs);
        return;
      }
      callback(null, null);
    });

    ctx.onResponseData((_c, chunk, callback) => {
      if (pipeline.mode === "hold") {
        // 挂起中的响应不该再收到 data（流已消费）；兜底转发
        callback(null, chunk);
        return;
      }
      if (pipeline.mode === "buffer") {
        // 完整缓冲（放行时按序一次性转发），截断只影响采集展示
        pipeline.chunks.push(chunk);
        if (pipeline.chunks.reduce((n, b) => n + b.length, 0) > MAX_BODY_BYTES) {
          pipeline.truncated = true;
        }
        pipeline.dataCallbacks.push(callback); // 逐个挂起，end 时按序一次性放行
        return;
      }
      this.collectChunk(pending.resChunks, chunk, () => {
        pending.resTruncated = true;
      });
      if (this.throttle.enabled && this.throttle.bandwidthKBps > 0) {
        const delayMs = Math.round((chunk.length * 1000) / (this.throttle.bandwidthKBps * 1024));
        setTimeout(() => callback(null, chunk), Math.min(delayMs, 60_000));
        return;
      }
      callback(null, chunk);
    });

    ctx.onResponseEnd((_c, callback) => {
      if (pipeline.mode === "buffer") {
        const rule = this.matchRule(pending.session.host, pending.session.path, pending.session.method);
        let body = Buffer.concat(pipeline.chunks);
        if (rule?.action.type === "replaceBody" && rule.action.value !== undefined) {
          body = Buffer.from(rule.action.value, "utf-8");
        }
        // 记录改写后的最终 body
        pending.resChunks = body.length > MAX_BODY_BYTES ? [body.subarray(0, MAX_BODY_BYTES)] : body.length > 0 ? [body] : [];
        pending.resTruncated = pipeline.truncated || body.length > MAX_BODY_BYTES;
        const flush = (): void => {
          const cbs = pipeline.dataCallbacks;
          pipeline.dataCallbacks = [];
          cbs.forEach((cb, i) => cb(null, i === 0 ? body : Buffer.alloc(0)));
          pending.session.responseBody = joinBuffers(pending.resChunks);
          pending.session.responseBodyTruncated = pending.resTruncated;
          pending.session.requestBodyTruncated = pending.reqTruncated;
          pending.session.durationMs = Date.now() - pending.session.startedAt;
          this.commitSession(pending.session);
          this.pending.delete(ctx);
          callback();
        };
        const delayMs = rule?.action.type === "delay" ? rule.action.delayMs ?? 0 : 0;
        if (delayMs > 0) {
          setTimeout(flush, Math.min(delayMs, 60_000));
        } else {
          flush();
        }
        return;
      }

      pending.session.responseBody = joinBuffers(pending.resChunks);
      pending.session.responseBodyTruncated = pending.resTruncated;
      pending.session.requestBodyTruncated = pending.reqTruncated;
      pending.session.durationMs = Date.now() - pending.session.startedAt;
      // 已在 handleRequest 里以 pending 态 push 过（session:new），这里用 update 覆盖，
      // 否则渲染端会重复追加同一条会话
      this.commitSession(pending.session);
      this.pending.delete(ctx);
      callback();
    });
  }

  private handleError(ctx: import("http-mitm-proxy").ProxyContext | null, err: Error & { code?: string }): void {
    const pending = ctx ? this.pending.get(ctx) : undefined;
    if (pending) {
      const aborted = err.code === "ECONNRESET" || err.code === "ERR_STREAM_PREMATURE_CLOSE" || err.code === "EPIPE";
      // https 且未收到任何响应即被客户端断开 → 大概率是应用校验证书失败
      const pinning = ctx?.isHttps && !pending.gotResponseStart && aborted;
      pending.session.error = pinning
        ? "疑似 SSL Pinning：客户端拒绝了抓包证书并主动断开（需 root/越狱或 Frida 绕过）"
        : aborted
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
      this.commitSession(pending.session);
      this.pending.delete(ctx);
      // 连接已断，挂起中的断点直接清理（不再放行）
      for (const [holdId, hold] of this.holds) {
        if (hold.ctx === ctx) this.holds.delete(holdId);
      }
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

  // —— WebSocket 采集 ——

  private handleWsConnection(ctx: WsContext, callback: () => void): void {
    const url: string = ctx.proxyToServerWebSocketOptions?.url ?? "";
    const seq = ++this.seq;
    const id = this.nextId(seq);
    let host = "";
    let path = "/";
    try {
      const u = new URL(url || "ws://unknown");
      host = u.host;
      path = u.pathname + u.search;
    } catch {
      /* keep defaults */
    }
    const session: CaptureSession = {
      id,
      seq,
      startedAt: Date.now(),
      durationMs: null,
      method: "WEBSOCKET",
      url,
      host,
      path,
      protocol: ctx.isSSL ? "https" : "http",
      requestHeaders: {},
      requestBody: null,
      requestBodyTruncated: false,
      responseStatus: 101,
      responseStatusText: "Switching Protocols",
      responseHeaders: {},
      responseBody: null,
      responseBodyTruncated: false,
      error: null,
      clientIP: ctx.clientToProxyWebSocket?._socket?.remoteAddress ?? null,
      wsFrames: [],
    };
    this.wsRecords.set(ctx, { session, frames: [], updateTimer: null, finalized: false });
    if (!this.paused && this.scopeAllows(host)) {
      this.emit("session:new", session);
      this.touchClient(session.clientIP, "capture");
    }
    callback();
  }

  private recordWsFrame(
    ctx: WsContext,
    dir: "c2s" | "s2c",
    data: Buffer,
    flags: unknown,
    callback: (err: unknown, data: Buffer, flags: unknown) => void,
  ): void {
    const rec = this.wsRecords.get(ctx);
    if (rec && !rec.finalized) {
      if (rec.frames.length < MAX_WS_FRAMES) {
        rec.frames.push({
          dir,
          data: Buffer.isBuffer(data) ? data.toString("base64") : Buffer.from(String(data)).toString("base64"),
          binary: !!flags,
          at: Date.now(),
        });
      }
      if (!rec.updateTimer) {
        rec.updateTimer = setTimeout(() => {
          rec.updateTimer = null;
          rec.session.wsFrames = [...rec.frames];
          this.emit("session:update", rec.session);
        }, WS_UPDATE_INTERVAL_MS);
      }
    }
    callback(null, data, flags);
  }

  private finalizeWs(ctx: unknown): void {
    const rec = this.wsRecords.get(ctx);
    if (!rec || rec.finalized) return;
    rec.finalized = true;
    if (rec.updateTimer) clearTimeout(rec.updateTimer);
    rec.session.wsFrames = [...rec.frames];
    rec.session.durationMs = Date.now() - rec.session.startedAt;
    if (!this.paused && this.scopeAllows(rec.session.host)) {
      this.commitSession(rec.session);
    }
    this.wsRecords.delete(ctx);
  }

  // —— 内部工具 ——

  /** 会话入环形缓冲 + 落盘 + 通知渲染端（统一终态出口） */
  private commitSession(session: CaptureSession): void {
    this.sessions.push(session);
    if (this.sessions.length > MAX_SESSIONS) {
      this.sessions.splice(0, this.sessions.length - MAX_SESSIONS);
    }
    this.store.append(session);
    this.emit("session:update", session);
    this.emitChanged();
  }

  private nextId(seq: number): string {
    return `s${Date.now().toString(36)}-${seq}`;
  }

  private resolveUrl(
    rawUrl: string,
    hostHeader: string,
    scheme: string,
  ): { host: string; path: string } {
    try {
      const parsed = new URL(rawUrl.startsWith("http") ? rawUrl : `${scheme}://${hostHeader || "unknown"}${rawUrl.startsWith("/") ? rawUrl : "/" + rawUrl}`);
      return { host: parsed.host, path: parsed.pathname + parsed.search };
    } catch {
      return { host: hostHeader || "unknown", path: rawUrl };
    }
  }

  private scopeAllows(host: string): boolean {
    if (this.scope.include.length > 0 && !hostMatchesAny(host, this.scope.include)) {
      return false;
    }
    if (this.scope.exclude.length > 0 && hostMatchesAny(host, this.scope.exclude)) {
      return false;
    }
    return true;
  }

  private matchRule(host: string, path: string, method: string): RewriteRule | null {
    for (const r of this.rewriteRules) {
      if (!r.enabled) continue;
      if (r.method && r.method.toUpperCase() !== method) continue;
      if (r.host && !hostMatchesAny(host, [r.host])) continue;
      if (r.path && !path.startsWith(r.path)) continue;
      return r;
    }
    return null;
  }

  private collectChunk(target: Buffer[], chunk: Buffer, onOverflow: () => void): void {
    const current = target.reduce((n, b) => n + b.length, 0);
    if (current < MAX_BODY_BYTES) {
      target.push(chunk);
    } else {
      onOverflow();
    }
  }

  private drainChunks(source: Buffer[], target: Buffer[], onOverflow: () => void): void {
    for (const chunk of source) {
      this.collectChunk(target, chunk, onOverflow);
    }
  }

  private touchClient(ip: string | null | undefined, source: ProxyClient["source"]): void {
    if (!ip) return;
    const entry = this.clients.get(ip) ?? { ip, lastSeen: 0, hits: 0, source };
    entry.lastSeen = Date.now();
    entry.hits += 1;
    entry.source = source;
    this.clients.set(ip, entry);
    if (this.clients.size > 200) {
      // 防膨胀：淘汰最久未活跃的设备
      const oldest = [...this.clients.values()].sort((a, b) => a.lastSeen - b.lastSeen)[0];
      if (oldest) this.clients.delete(oldest.ip);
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

/** http-mitm-proxy 的 WebSocket ctx 形状（库未导出类型） */
interface WsContext {
  isSSL: boolean;
  proxyToServerWebSocketOptions?: { url?: string };
  clientToProxyWebSocket?: { _socket?: { remoteAddress?: string } };
  [key: string]: unknown;
}

/** http-mitm-proxy 运行时存在但类型定义缺失的 WebSocket 钩子 */
interface WsProxyHooks {
  onWebSocketConnection(fn: (ctx: WsContext, callback: () => void) => void): void;
  onWebSocketSend(
    fn: (ctx: WsContext, data: Buffer, flags: unknown, callback: (err: unknown, data: Buffer, flags: unknown) => void) => void,
  ): void;
  onWebSocketMessage(
    fn: (ctx: WsContext, data: Buffer, flags: unknown, callback: (err: unknown, data: Buffer, flags: unknown) => void) => void,
  ): void;
  onWebSocketClose(fn: (ctx: WsContext, ...args: unknown[]) => void): void;
}

function joinBuffers(chunks: Buffer[]): string {
  if (chunks.length === 0) return "";
  return Buffer.concat(chunks).toString("base64");
}
