// ============================================================
// Electron 主进程入口
// - 窗口生命周期（dev 时连 Vite dev server，产物时加载 dist-renderer）
// - 代理内核启动（8899 起逐个尝试端口）
// - IPC：状态/暂停/清空/系统代理/存文件/证书定位
// ============================================================
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import * as path from "path";
import { CaptureServer } from "./captureServer";
import {
  initSystemProxyBackupDir,
  isSystemProxyTakenOver,
  toggleSystemProxy,
} from "./systemProxy";
import type {
  BreakpointReleasePayload,
  BreakpointSetting,
  CaptureSession,
  ProxyStatus,
  RewriteRule,
  ScopeSetting,
  ThrottleSetting,
  UpstreamProxySetting,
} from "../shared/capture";

const PREFERRED_PORT = 8899;
const PORT_ATTEMPTS = 10; // 8899..8908

let mainWindow: BrowserWindow | null = null;
let server: CaptureServer | null = null;
/** 系统代理是否处于本应用接管态：决定退出时是否需要恢复 */
let systemProxyTakenOver = false;
let quitting = false;

const isDev = !!process.env.VITE_DEV_SERVER_URL;

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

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
      // preload 只用 contextBridge/ipcRenderer，沙箱模式下即可工作
      sandbox: true,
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

  // 外链一律走系统浏览器（仅 http/https）
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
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
  ipcMain.handle("ecap:toggle-system-proxy", async (_e, enable: boolean) => {
    const st = server!.buildStatus();
    const host = st.lanAddresses[0] ?? "127.0.0.1";
    const result = await toggleSystemProxy(enable, host, st.port);
    systemProxyTakenOver = result.enabled;
    return result;
  });
  ipcMain.handle("ecap:get-system-proxy", () => isSystemProxyTakenOver());
  ipcMain.handle("ecap:open-external", (_e, url: string) => {
    // 只放行 http/https，防止 file:// 等任意协议被 shell.openExternal 执行
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });
  ipcMain.handle("ecap:reveal-cert", () => {
    const st = server!.buildStatus();
    shell.showItemInFolder(st.caPath);
  });

  // —— 会话 / 历史 / 抓包控制 ——
  ipcMain.handle("ecap:get-sessions", () => server!.getRecentSessions());
  ipcMain.handle("ecap:set-scope", (_e, scope: ScopeSetting) => {
    server!.setScope(scope);
  });
  ipcMain.handle("ecap:replay", (_e, session: CaptureSession) => server!.replay(session));
  ipcMain.handle("ecap:list-history-days", () => server!.listHistoryDays());
  ipcMain.handle("ecap:load-history-day", (_e, day: string) => {
    server!.loadHistoryDay(day);
  });
  ipcMain.handle("ecap:set-rewrite-rules", (_e, rules: RewriteRule[]) => {
    server!.setRewriteRules(rules);
  });
  ipcMain.handle("ecap:set-throttle", (_e, setting: ThrottleSetting) => {
    server!.setThrottle(setting);
  });
  ipcMain.handle("ecap:set-upstream-proxy", (_e, setting: UpstreamProxySetting) => {
    server!.setUpstreamProxy(setting);
  });
  ipcMain.handle("ecap:set-breakpoints", (_e, setting: BreakpointSetting) => {
    server!.setBreakpoints(setting);
  });
  ipcMain.handle("ecap:release-breakpoint", (_e, payload: BreakpointReleasePayload) => {
    server!.releaseBreakpoint(payload);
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
  initSystemProxyBackupDir(app.getPath("userData"));
  // 上次可能崩溃退出：快照文件还在说明系统代理仍被接管，开关与退出恢复都以此为据
  systemProxyTakenOver = isSystemProxyTakenOver();

  server = new CaptureServer();
  server.setPersistenceDir(path.join(app.getPath("userData"), "sessions"));
  server.on("session:new", (s: CaptureSession) => broadcast("ecap:session-new", s));
  server.on("session:update", (s: CaptureSession) => broadcast("ecap:session-update", s));
  server.on("status", (st: ProxyStatus) => broadcast("ecap:status", st));
  server.on("history:loaded", (sessions: CaptureSession[]) =>
    broadcast("ecap:history-loaded", sessions),
  );
  server.on("breakpoint:hold", (hold: unknown) => broadcast("ecap:breakpoint-hold", hold));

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

app.on("before-quit", (event) => {
  if (quitting || !systemProxyTakenOver) return;
  // 只有接管过系统代理才需要恢复；用户从未开启过开关时绝不触碰系统代理，
  // 避免清掉用户自己配置的代理
  quitting = true;
  event.preventDefault();
  void (async () => {
    try {
      const st = server?.buildStatus();
      if (st) {
        const host = st.lanAddresses[0] ?? "127.0.0.1";
        await toggleSystemProxy(false, host, st.port);
      }
    } finally {
      server?.stop();
      app.exit(0);
    }
  })();
});
