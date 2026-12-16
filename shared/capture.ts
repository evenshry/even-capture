// ============================================================
// 主进程 / 渲染进程共享类型与常量
// ============================================================

/** 会话环形缓冲上限（主进程采集与渲染端展示共用，防止两侧不一致） */
export const MAX_SESSIONS = 5000;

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
  /** 操作后系统代理是否处于"被本应用接管"状态（供开关状态同步） */
  enabled: boolean;
}

/** preload 暴露到 window.ecap 的桥接口 */
export interface EcapBridge {
  getStatus(): Promise<ProxyStatus>;
  setPaused(paused: boolean): Promise<void>;
  clearSessions(): Promise<void>;
  toggleSystemProxy(enable: boolean): Promise<SystemProxyResult>;
  /** 系统代理当前是否被本应用接管（启动回查用） */
  getSystemProxy(): Promise<boolean>;
  saveFile(name: string, content: string): Promise<string | null>;
  /** 二进制文件保存：base64 → Buffer 落盘 */
  saveBinary(name: string, base64: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  revealCert(): Promise<void>;
  onSessionNew(cb: (s: CaptureSession) => void): () => void;
  onSessionUpdate(cb: (s: CaptureSession) => void): () => void;
  onStatus(cb: (s: ProxyStatus) => void): () => void;
}
