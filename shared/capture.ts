// ============================================================
// 主进程 / 渲染进程共享类型
// ============================================================

/** 请求体/响应体统一 base64 存储与传输，渲染端按 content-type 决定解码方式 */
export interface CaptureSession {
  id: string;
  startedAt: number; // ms epoch
  durationMs: number | null; // null = 未完成
  method: string;
  url: string;
  host: string;
  path: string;
  protocol: "http" | "https";
  requestHeaders: Record<string, string>;
  requestBody: string | null; // base64
  requestBodyTruncated: boolean;
  responseStatus: number | null;
  responseStatusText: string | null;
  responseHeaders: Record<string, string>;
  responseBody: string | null; // base64
  responseBodyTruncated: boolean;
  error: string | null;
  clientIP: string | null;
}

export interface ProxyStatus {
  running: boolean;
  port: number;
  portalPort: number; // 证书/引导页 HTTP 服务端口
  lanAddresses: string[]; // 局域网 IPv4 列表
  caPath: string; // CA 根证书文件绝对路径
  caUrl: string; // http://<lan>:<portal>/ca.pem（手机扫码用）
  paused: boolean;
  error: string | null;
}

export interface SystemProxyResult {
  ok: boolean;
  detail: string;
}

/** preload 暴露到 window.ecap 的桥接口 */
export interface EcapBridge {
  getStatus(): Promise<ProxyStatus>;
  setPaused(paused: boolean): Promise<void>;
  clearSessions(): Promise<void>;
  toggleSystemProxy(enable: boolean): Promise<SystemProxyResult>;
  saveFile(name: string, content: string): Promise<string | null>;
  /** 二进制文件保存：base64 → Buffer 落盘 */
  saveBinary(name: string, base64: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  revealCert(): Promise<void>;
  onSessionNew(cb: (s: CaptureSession) => void): () => void;
  onSessionUpdate(cb: (s: CaptureSession) => void): () => void;
  onStatus(cb: (s: ProxyStatus) => void): () => void;
}
