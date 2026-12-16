// ============================================================
// 主进程 / 渲染进程共享类型与常量
// ============================================================

/** 会话环形缓冲上限（主进程采集与渲染端展示共用，防止两侧不一致） */
export const MAX_SESSIONS = 5000;

/** WebSocket 单会话帧记录上限 */
export const MAX_WS_FRAMES = 200;

/** 请求体/响应体统一 base64 存储与传输，渲染端按 content-type 决定解码方式 */
export interface CaptureSession {
  id: string;
  /** 全局自增序号（列表显示与排序用，与过滤无关） */
  seq: number;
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
  /** 由「重放」功能产生的会话 */
  replay?: boolean;
  /** WebSocket 会话的消息帧（按时间序，超出上限截断） */
  wsFrames?: WsFrame[];
}

export interface WsFrame {
  /** c2s = 客户端发往服务端，s2c = 服务端发往客户端 */
  dir: "c2s" | "s2c";
  data: string; // base64
  binary: boolean;
  at: number; // ms epoch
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
  /** 已连接设备（门户访问 + 抓包来源聚合） */
  clients: ProxyClient[];
}

export interface ProxyClient {
  ip: string;
  lastSeen: number; // ms epoch
  hits: number;
  source: "portal" | "capture";
}

export interface SystemProxyResult {
  ok: boolean;
  detail: string;
  /** 操作后系统代理是否处于"被本应用接管"状态（供开关状态同步） */
  enabled: boolean;
}

// —— 抓包范围 ——

/** include/exclude 均为 host 后缀匹配（不区分大小写）；空数组表示不过滤 */
export interface ScopeSetting {
  include: string[];
  exclude: string[];
}

// —— 请求重放 ——

export interface ReplayResult {
  ok: boolean;
  detail: string;
  /** 重放产生的会话 id（成功时返回） */
  sessionId?: string;
}

// —— 重写规则 ——

export type RewriteActionType = "redirect" | "replaceBody" | "replaceStatus" | "delay";

export interface RewriteRule {
  id: string;
  enabled: boolean;
  /** 可选匹配条件，留空 = 匹配任意 */
  method?: string;
  host?: string;
  /** 路径前缀或完整匹配（大小写敏感） */
  path?: string;
  action: {
    type: RewriteActionType;
    /** redirect: 新路径（/xxx?a=1）；replaceBody: 文本内容；replaceStatus: 不需要；delay: 不需要 */
    value?: string;
    /** replaceStatus 的目标状态码 */
    status?: number;
    /** delay 的毫秒数 */
    delayMs?: number;
  };
}

// —— 限速模拟 ——

export interface ThrottleSetting {
  enabled: boolean;
  /** 每个响应附加的固定延迟 */
  latencyMs: number;
  /** 响应体带宽上限（KB/s），0 = 不限 */
  bandwidthKBps: number;
}

// —— 上游代理链 ——

export interface UpstreamProxySetting {
  enabled: boolean;
  host: string;
  port: number;
}

// —— 断点 ——

export interface BreakpointSetting {
  enabled: boolean;
  /** 可选：仅对匹配的 host 后缀生效 */
  host?: string;
  request: boolean;
  response: boolean;
}

export interface BreakpointHold {
  id: string;
  phase: "request" | "response";
  heldAt: number;
  session: CaptureSession;
  requestHeaders: Record<string, string>;
  requestBodyB64: string | null;
  responseStatus: number | null;
  responseStatusText: string | null;
  responseHeaders: Record<string, string>;
  responseBodyB64: string | null;
}

export type BreakpointAction = "resume" | "abort";

export interface BreakpointReleasePayload {
  id: string;
  action: BreakpointAction;
  /** resume 时可选的修改内容（phase 对应方向的覆盖值） */
  headers?: Record<string, string>;
  status?: number;
  /** 修改后的 body（base64；null = 保持原样） */
  bodyB64?: string | null;
}

// —— 会话持久化 / 历史 ——

export interface HistoryDay {
  /** YYYY-MM-DD */
  day: string;
  sizeBytes: number;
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

  /** 启动时加载持久化的最近会话（环形缓冲尾部） */
  getSessions(): Promise<CaptureSession[]>;
  /** 设置抓包范围（include/exclude host 后缀；空数组 = 不过滤） */
  setScope(scope: ScopeSetting): Promise<void>;
  /** 经代理重放一个会话（产生带 replay 标记的新会话） */
  replay(session: CaptureSession): Promise<ReplayResult>;

  /** 历史会话：列出可回看的日期 */
  listHistoryDays(): Promise<HistoryDay[]>;
  /** 加载某天的全部会话（结果经 onHistoryLoaded 事件返回） */
  loadHistoryDay(day: string): Promise<void>;

  setRewriteRules(rules: RewriteRule[]): Promise<void>;
  setThrottle(setting: ThrottleSetting): Promise<void>;
  setUpstreamProxy(setting: UpstreamProxySetting): Promise<void>;
  setBreakpoints(setting: BreakpointSetting): Promise<void>;
  /** 释放一个被断点挂起的请求/响应 */
  releaseBreakpoint(payload: BreakpointReleasePayload): Promise<void>;

  onSessionNew(cb: (s: CaptureSession) => void): () => void;
  onSessionUpdate(cb: (s: CaptureSession) => void): () => void;
  onStatus(cb: (s: ProxyStatus) => void): () => void;
  /** 历史会话加载完成（loadHistoryDay 的结果） */
  onHistoryLoaded(cb: (sessions: CaptureSession[]) => void): () => void;
  /** 断点挂起事件（需要用户裁决） */
  onBreakpointHold(cb: (h: BreakpointHold) => void): () => void;
}
