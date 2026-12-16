// ============================================================
// http-mitm-proxy 最小类型声明
// 只声明本项目用到的方法与字段；回调签名以 v1.x 实际 API 为准
// ============================================================
declare module "http-mitm-proxy" {
  import type { IncomingMessage, ServerResponse } from "http";

  export interface ProxyContext {
    clientToProxyRequest: IncomingMessage;
    proxyToClientResponse: ServerResponse;
    proxyToServerRequest?: IncomingMessage;
    serverToProxyResponse?: IncomingMessage;
    isHttps?: boolean;
    onRequestData(
      fn: (
        ctx: ProxyContext,
        chunk: Buffer,
        callback: (err: unknown, chunk: Buffer | null) => void,
      ) => void,
    ): void;
    onRequestEnd(
      fn: (ctx: ProxyContext, callback: () => void) => void,
    ): void;
    onResponse(
      fn: (
        ctx: ProxyContext,
        callback: (err: unknown, response: unknown | null) => void,
      ) => void,
    ): void;
    onResponseData(
      fn: (
        ctx: ProxyContext,
        chunk: Buffer,
        callback: (err: unknown, chunk: Buffer | null) => void,
      ) => void,
    ): void;
    onResponseEnd(
      fn: (ctx: ProxyContext, callback: () => void) => void,
    ): void;
    clientToProxyWebSocketConnection?: unknown;
    [key: string]: unknown;
  }

  /** 运行时具名导出：const { Proxy } = require("http-mitm-proxy") */
  export class Proxy {
    onRequest(
      fn: (ctx: ProxyContext, callback: (err?: unknown) => void) => void,
    ): void;
    onError(
      fn: (ctx: ProxyContext | null, err: Error & { code?: string }, kind?: string) => void,
    ): void;
    // 注意：这两个在库 v1.x 中是"可覆盖的默认处理器"属性，不是注册方法——
    // 覆盖方式是直接赋值，不是调用
    onCertificateRequired: (
      hostname: string,
      callback: (
        err: unknown,
        files: { keyFile: string; certFile: string; hosts?: string[] },
      ) => void,
    ) => void;
    onCertificateMissing: (
      ctx: { hostname: string },
      files: { keyFile?: string; certFile?: string; hosts?: string[] },
      callback: (
        err: unknown,
        files: { keyFileData: string; certFileData: string; hosts?: string[] },
      ) => void,
    ) => void;
    listen(options: {
      port: number;
      host?: string;
      sslCaDir?: string;
      keepAlive?: boolean;
      forceSni?: boolean;
    }): void;
    close(): void;
  }
}
