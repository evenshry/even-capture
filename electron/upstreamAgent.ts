// ============================================================
// 经上游代理隧道的 https.Agent —— CONNECT 建隧道后在其上做 TLS
// http-mitm-proxy 不支持上游代理，这里以自定义 agent 接管
// "到源站"的连接建立（HTTP 明文目标则在请求前重写目标为上游）
// ============================================================
import * as https from "https";
import * as net from "net";
import * as tls from "tls";
import type { Duplex } from "stream";

interface UpstreamEndpoint {
  host: string;
  port: number;
}

type CreateConnectionCallback = (err: Error | null, stream: Duplex) => void;

export class TunnelThroughUpstreamAgent extends https.Agent {
  private readonly upstream: UpstreamEndpoint;

  constructor(upstream: UpstreamEndpoint, options?: https.AgentOptions) {
    super({ keepAlive: true, ...options });
    this.upstream = upstream;
  }

  // 签名对齐 https.Agent.createConnection
  createConnection(
    options: https.RequestOptions,
    callback?: CreateConnectionCallback,
  ): Duplex | null | undefined {
    if (!callback) return undefined;
    const targetHost = options.host ?? "";
    const targetPort = options.port ?? 443;
    const socket = net.connect({ host: this.upstream.host, port: this.upstream.port }, () => {
      socket.write(
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
          `Host: ${targetHost}:${targetPort}\r\n` +
          `Proxy-Connection: keep-alive\r\n\r\n`,
      );
    });

    let buf = Buffer.alloc(0);
    let settled = false;
    const onHead = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx === -1) return;
      socket.off("data", onHead);
      socket.off("error", onError);
      const statusLine = buf.subarray(0, buf.indexOf("\r\n")).toString("utf-8");
      if (/HTTP\/1\.[01] 2\d\d/.test(statusLine)) {
        settled = true;
        // 隧道建立，在其上发起 TLS（servername 用于 SNI 与证书校验）
        const tlsSocket = tls.connect({
          socket,
          servername: net.isIP(targetHost) ? undefined : targetHost,
        });
        callback(null, tlsSocket);
      } else {
        socket.destroy();
        settled = true;
        callback(new Error(`上游代理 CONNECT 失败：${statusLine}`), undefined as unknown as Duplex);
      }
    };
    const onError = (err: Error): void => {
      socket.off("data", onHead);
      if (!settled) callback(err, undefined as unknown as Duplex);
    };
    socket.on("data", onHead);
    socket.on("error", onError);
    return undefined;
  }
}
