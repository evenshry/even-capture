import type { CaptureSession, ProxyStatus } from "@shared/capture";
import { MAX_SESSIONS } from "@shared/capture";
import { create } from "zustand";
import { isFailedSession } from "@/utils/filters";
import { base64ByteSize } from "@/utils/format";

export type StatusFilter = "all" | "success" | "error" | "pending";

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
  filterText: string;
  filterMethod: string | null;
  filterStatus: StatusFilter;

  pushSession: (s: CaptureSession) => void;
  patchSession: (s: CaptureSession) => void;
  setStatus: (s: ProxyStatus) => void;
  select: (id: string | null) => void;
  clearSessions: () => void;
  setPaused: (p: boolean) => void;
  setFilterText: (t: string) => void;
  setFilterMethod: (m: string | null) => void;
  setFilterStatus: (f: StatusFilter) => void;
}

const ZERO_STATS: SessionStats = { total: 0, errors: 0, bytes: 0 };

/** 单条会话对统计的增量贡献 */
function statDelta(s: CaptureSession): { errors: number; bytes: number } {
  return { errors: isFailedSession(s) ? 1 : 0, bytes: base64ByteSize(s.responseBody) };
}

export const useCaptureStore = create<CaptureState>((set) => ({
  sessions: [],
  stats: ZERO_STATS,
  status: null,
  selectedId: null,
  paused: false,
  filterText: "",
  filterMethod: null,
  filterStatus: "all",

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

  setStatus: (status) => set({ status, paused: status.paused }),

  select: (id) => set({ selectedId: id }),

  clearSessions: () => set({ sessions: [], stats: ZERO_STATS, selectedId: null }),

  setPaused: (paused) => set({ paused }),

  setFilterText: (filterText) => set({ filterText }),
  setFilterMethod: (filterMethod) => set({ filterMethod }),
  setFilterStatus: (filterStatus) => set({ filterStatus }),
}));
