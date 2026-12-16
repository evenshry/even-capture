import type {
  BreakpointSetting,
  CaptureSession,
  ProxyStatus,
  RewriteRule,
  ScopeSetting,
  ThrottleSetting,
  UpstreamProxySetting,
} from "@shared/capture";
import { MAX_SESSIONS } from "@shared/capture";
import { create } from "zustand";
import { isFailedSession } from "@/utils/filters";
import { base64ByteSize } from "@/utils/format";

export type StatusFilter = "all" | "success" | "error" | "pending";

export interface FilterPreset {
  name: string;
  query: string;
}

/** 本地持久化的设置（localStorage；scope/throttle 等还会同步给主进程） */
export interface AppSettings {
  /** 排除显示的主机（host 后缀匹配） */
  hiddenHosts: string[];
  /** 隐藏静态资源 */
  hideStatic: boolean;
  presets: FilterPreset[];
  scope: ScopeSetting;
  throttle: ThrottleSetting;
  upstream: UpstreamProxySetting;
  breakpoints: BreakpointSetting;
  rewriteRules: RewriteRule[];
}

const DEFAULT_SETTINGS: AppSettings = {
  hiddenHosts: [],
  hideStatic: false,
  presets: [],
  scope: { include: [], exclude: [] },
  throttle: { enabled: false, latencyMs: 0, bandwidthKBps: 0 },
  upstream: { enabled: false, host: "", port: 8080 },
  breakpoints: { enabled: false, request: true, response: false },
  rewriteRules: [],
};

const SETTINGS_KEY = "ecap.settings.v1";

function loadSettings(): AppSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<AppSettings>;
    return { ...DEFAULT_SETTINGS, ...raw };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* 忽略存储异常 */
  }
}

/** 会话统计（增量维护：push/patch 只做 O(1) 调整，避免每条新会话全量重算） */
export interface SessionStats {
  total: number;
  errors: number;
  bytes: number;
}

interface CaptureState {
  sessions: CaptureSession[];
  stats: SessionStats;
  status: ProxyStatus | null;
  selectedId: string | null;
  paused: boolean;
  query: string;
  filterMethod: string | null;
  filterStatus: StatusFilter;
  settings: AppSettings;
  /** 清空前的会话备份（供撤销） */
  undoBackup: CaptureSession[] | null;

  pushSession: (s: CaptureSession) => void;
  patchSession: (s: CaptureSession) => void;
  replaceSessions: (list: CaptureSession[]) => void;
  setStatus: (s: ProxyStatus) => void;
  select: (id: string | null) => void;
  clearSessions: () => void;
  undoClear: () => void;
  dismissUndo: () => void;
  setPaused: (p: boolean) => void;
  setQuery: (t: string) => void;
  setFilterMethod: (m: string | null) => void;
  setFilterStatus: (f: StatusFilter) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  hideHost: (host: string) => void;
  showHost: (host: string) => void;
  savePreset: (preset: FilterPreset) => void;
  deletePreset: (name: string) => void;
}

const ZERO_STATS: SessionStats = { total: 0, errors: 0, bytes: 0 };

function computeStats(sessions: CaptureSession[]): SessionStats {
  let errors = 0;
  let bytes = 0;
  for (const s of sessions) {
    if (isFailedSession(s)) errors++;
    bytes += base64ByteSize(s.responseBody);
  }
  return { total: sessions.length, errors, bytes };
}

/** 单条会话对统计的增量贡献 */
function statDelta(s: CaptureSession): { errors: number; bytes: number } {
  return { errors: isFailedSession(s) ? 1 : 0, bytes: base64ByteSize(s.responseBody) };
}

export const useCaptureStore = create<CaptureState>((set, get) => ({
  sessions: [],
  stats: ZERO_STATS,
  status: null,
  selectedId: null,
  paused: false,
  query: "",
  filterMethod: null,
  filterStatus: "all",
  settings: loadSettings(),
  undoBackup: null,

  pushSession: (s) =>
    set((state) => {
      const sessions = [...state.sessions, s];
      let removed = { errors: 0, bytes: 0 };
      if (sessions.length > MAX_SESSIONS) {
        // 溢出的旧会话对统计的贡献要一并扣除，保证增量结果与全量重算一致
        const overflow = sessions.length - MAX_SESSIONS;
        for (const r of state.sessions.slice(0, overflow)) {
          removed.errors += isFailedSession(r) ? 1 : 0;
          removed.bytes += base64ByteSize(r.responseBody);
        }
        sessions.splice(0, overflow);
      }
      const inc = statDelta(s);
      return {
        sessions,
        stats: {
          total: sessions.length,
          errors: state.stats.errors - removed.errors + inc.errors,
          bytes: state.stats.bytes - removed.bytes + inc.bytes,
        },
      };
    }),

  patchSession: (s) =>
    set((state) => {
      const idx = state.sessions.findIndex((o) => o.id === s.id);
      if (idx === -1) return {};
      const old = state.sessions[idx];
      const sessions = state.sessions.slice();
      sessions[idx] = s;
      const out = statDelta(old);
      const inc = statDelta(s);
      return {
        sessions,
        stats: {
          total: sessions.length,
          errors: state.stats.errors - out.errors + inc.errors,
          bytes: state.stats.bytes - out.bytes + inc.bytes,
        },
      };
    }),

  replaceSessions: (list) =>
    set((state) => ({
      sessions: list,
      stats: computeStats(list),
      selectedId: list.some((s) => s.id === state.selectedId) ? state.selectedId : null,
    })),

  setStatus: (status) => set({ status, paused: status.paused }),

  select: (id) => set({ selectedId: id }),

  // 软清空：先备份供撤销，主进程缓冲同步清空
  clearSessions: () =>
    set((state) => ({
      undoBackup: state.sessions.length > 0 ? state.sessions : null,
      sessions: [],
      stats: ZERO_STATS,
      selectedId: null,
    })),

  undoClear: () =>
    set((state) => {
      const backup = state.undoBackup;
      if (!backup) return {};
      return { sessions: backup, stats: computeStats(backup), undoBackup: null };
    }),

  dismissUndo: () => set({ undoBackup: null }),

  setPaused: (paused) => set({ paused }),

  setQuery: (query) => set({ query }),
  setFilterMethod: (filterMethod) => set({ filterMethod }),
  setFilterStatus: (filterStatus) => set({ filterStatus }),

  updateSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    saveSettings(settings);
    set({ settings });
  },

  hideHost: (host) => {
    const { settings } = get();
    if (!settings.hiddenHosts.includes(host)) {
      get().updateSettings({ hiddenHosts: [...settings.hiddenHosts, host] });
    }
  },

  showHost: (host) => {
    const { settings } = get();
    get().updateSettings({ hiddenHosts: settings.hiddenHosts.filter((h) => h !== host) });
  },

  savePreset: (preset) => {
    const { settings } = get();
    const presets = [...settings.presets.filter((p) => p.name !== preset.name), preset];
    get().updateSettings({ presets });
  },

  deletePreset: (name) => {
    const { settings } = get();
    get().updateSettings({ presets: settings.presets.filter((p) => p.name !== name) });
  },
}));
