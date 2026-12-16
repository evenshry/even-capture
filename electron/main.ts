// ============================================================
// Electron 主进程入口
// - 窗口生命周期（dev 时连 Vite dev server，产物时加载 dist-renderer）
// - 代理内核启动（8899 起逐个尝试端口）
// - IPC：状态/暂停/清空/系统代理/存文件/证书定位
// ============================================================
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import * as path from "path";
import { CaptureServer } from "./captureServer";
import { toggleSystemProxy } from "./systemProxy";
import type { CaptureSession, ProxyStatus } from "../shared/capture";

const PREFERRED_PORT = 8899;
const PORT_ATTEMPTS = 10; // 8899..8908

let mainWindow: BrowserWindow | null = null;
let server: CaptureServer | null = null;

const isDev = !!process.env.VITE_DEV_SERVER_URL;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1040,
    minHeight: 640,
    title: "Even Capture",
    backgroundColor: "#0f1115",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload 需要 require("electron") 完整 API
    },
  });

  // 窗口标题固定，页面 document.title 不覆盖
  mainWindow.on("page-title-updated", (e) => e.preventDefault());

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL!);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist-renderer", "index.html"));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // 外链一律走系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
}

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function startProxy(): Promise<ProxyStatus> {
  const caDir = path.join(app.getPath("userData"), "ca");
  let lastError: string | null = null;
  for (let i = 0; i < PORT_ATTEMPTS; i++) {
    const port = PREFERRED_PORT + i;
    try {
      await server!.start(port, caDir);
      console.log(`[even-capture] proxy started on :${port}`);
      return server!.buildStatus();
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.warn(`[even-capture] proxy start failed on :${port} → ${lastError}`);
      server!.stop();
    }
  }
  return server!.buildStatus(lastError ?? "代理启动失败");
}

function registerIpc(): void {
  ipcMain.handle("ecap:get-status", () => server!.buildStatus());
  ipcMain.handle("ecap:set-paused", (_e, paused: boolean) => {
    server!.setPaused(paused);
  });
  ipcMain.handle("ecap:clear-sessions", () => {
    server!.clearSessions();
  });
  ipcMain.handle("ecap:toggle-system-proxy", (_e, enable: boolean) => {
    const st = server!.buildStatus();
    const host = st.lanAddresses[0] ?? "127.0.0.1";
    return toggleSystemProxy(enable, host, st.port);
  });
  ipcMain.handle("ecap:open-external", (_e, url: string) => {
    void shell.openExternal(url);
  });
  ipcMain.handle("ecap:reveal-cert", () => {
    const st = server!.buildStatus();
    shell.showItemInFolder(st.caPath);
  });
  ipcMain.handle(
    "ecap:save-file",
    async (_e, name: string, content: string): Promise<string | null> => {
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, { defaultPath: name });
      if (result.canceled || !result.filePath) return null;
      await import("fs").then((fs) => fs.promises.writeFile(result.filePath!, content, "utf-8"));
      return result.filePath;
    },
  );
  ipcMain.handle(
    "ecap:save-binary",
    async (_e, name: string, base64: string): Promise<string | null> => {
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, { defaultPath: name });
      if (result.canceled || !result.filePath) return null;
      await import("fs").then((fs) =>
        fs.promises.writeFile(result.filePath!, Buffer.from(base64, "base64")),
      );
      return result.filePath;
    },
  );
}

app.whenReady().then(async () => {
  server = new CaptureServer();
  server.on("session:new", (s: CaptureSession) => broadcast("ecap:session-new", s));
  server.on("session:update", (s: CaptureSession) => broadcast("ecap:session-update", s));
  server.on("status", (st: ProxyStatus) => broadcast("ecap:status", st));

  registerIpc();
  await startProxy();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  // macOS 惯例：窗口全关但应用保持存活，代理继续跑（下次 activate 重建窗口）
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  // 系统代理若被接管，退出前恢复，避免用户断网
  if (server) {
    const st = server.buildStatus();
    const host = st.lanAddresses[0] ?? "127.0.0.1";
    void toggleSystemProxy(false, host, st.port);
    server.stop();
  }
});
