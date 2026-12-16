// ============================================================
// preload —— 以 contextBridge 暴露类型安全的桥接 API
// ============================================================
import { contextBridge, ipcRenderer } from "electron";
import type {
  BreakpointHold,
  BreakpointReleasePayload,
  BreakpointSetting,
  CaptureSession,
  HistoryDay,
  ProxyStatus,
  ReplayResult,
  RewriteRule,
  ScopeSetting,
  SystemProxyResult,
  ThrottleSetting,
  UpstreamProxySetting,
} from "../shared/capture";

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: unknown, payload: T): void => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const bridge = {
  getStatus: (): Promise<ProxyStatus> => ipcRenderer.invoke("ecap:get-status"),
  setPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke("ecap:set-paused", paused),
  clearSessions: (): Promise<void> => ipcRenderer.invoke("ecap:clear-sessions"),
  toggleSystemProxy: (enable: boolean): Promise<SystemProxyResult> =>
    ipcRenderer.invoke("ecap:toggle-system-proxy", enable),
  getSystemProxy: (): Promise<boolean> => ipcRenderer.invoke("ecap:get-system-proxy"),
  saveFile: (name: string, content: string): Promise<string | null> =>
    ipcRenderer.invoke("ecap:save-file", name, content),
  saveBinary: (name: string, base64: string): Promise<string | null> =>
    ipcRenderer.invoke("ecap:save-binary", name, base64),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("ecap:open-external", url),
  revealCert: (): Promise<void> => ipcRenderer.invoke("ecap:reveal-cert"),

  getSessions: (): Promise<CaptureSession[]> => ipcRenderer.invoke("ecap:get-sessions"),
  setScope: (scope: ScopeSetting): Promise<void> => ipcRenderer.invoke("ecap:set-scope", scope),
  replay: (session: CaptureSession): Promise<ReplayResult> =>
    ipcRenderer.invoke("ecap:replay", session),
  listHistoryDays: (): Promise<HistoryDay[]> => ipcRenderer.invoke("ecap:list-history-days"),
  loadHistoryDay: (day: string): Promise<void> => ipcRenderer.invoke("ecap:load-history-day", day),

  setRewriteRules: (rules: RewriteRule[]): Promise<void> =>
    ipcRenderer.invoke("ecap:set-rewrite-rules", rules),
  setThrottle: (setting: ThrottleSetting): Promise<void> =>
    ipcRenderer.invoke("ecap:set-throttle", setting),
  setUpstreamProxy: (setting: UpstreamProxySetting): Promise<void> =>
    ipcRenderer.invoke("ecap:set-upstream-proxy", setting),
  setBreakpoints: (setting: BreakpointSetting): Promise<void> =>
    ipcRenderer.invoke("ecap:set-breakpoints", setting),
  releaseBreakpoint: (payload: BreakpointReleasePayload): Promise<void> =>
    ipcRenderer.invoke("ecap:release-breakpoint", payload),

  onSessionNew: (cb: (s: CaptureSession) => void) => subscribe("ecap:session-new", cb),
  onSessionUpdate: (cb: (s: CaptureSession) => void) => subscribe("ecap:session-update", cb),
  onStatus: (cb: (s: ProxyStatus) => void) => subscribe("ecap:status", cb),
  onHistoryLoaded: (cb: (sessions: CaptureSession[]) => void) =>
    subscribe("ecap:history-loaded", cb),
  onBreakpointHold: (cb: (h: BreakpointHold) => void) => subscribe("ecap:breakpoint-hold", cb),
};

export type EcapBridgeActual = typeof bridge;

contextBridge.exposeInMainWorld("ecap", bridge);
