// ============================================================
// preload —— 以 contextBridge 暴露类型安全的桥接 API
// ============================================================
import { contextBridge, ipcRenderer } from "electron";
import type { CaptureSession, ProxyStatus } from "../shared/capture";

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: unknown, payload: T): void => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const bridge = {
  getStatus: (): Promise<ProxyStatus> => ipcRenderer.invoke("ecap:get-status"),
  setPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke("ecap:set-paused", paused),
  clearSessions: (): Promise<void> => ipcRenderer.invoke("ecap:clear-sessions"),
  toggleSystemProxy: (enable: boolean) => ipcRenderer.invoke("ecap:toggle-system-proxy", enable),
  getSystemProxy: (): Promise<boolean> => ipcRenderer.invoke("ecap:get-system-proxy"),
  saveFile: (name: string, content: string): Promise<string | null> =>
    ipcRenderer.invoke("ecap:save-file", name, content),
  saveBinary: (name: string, base64: string): Promise<string | null> =>
    ipcRenderer.invoke("ecap:save-binary", name, base64),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("ecap:open-external", url),
  revealCert: (): Promise<void> => ipcRenderer.invoke("ecap:reveal-cert"),
  onSessionNew: (cb: (s: CaptureSession) => void) => subscribe("ecap:session-new", cb),
  onSessionUpdate: (cb: (s: CaptureSession) => void) => subscribe("ecap:session-update", cb),
  onStatus: (cb: (s: ProxyStatus) => void) => subscribe("ecap:status", cb),
};

export type EcapBridgeActual = typeof bridge;

contextBridge.exposeInMainWorld("ecap", bridge);
