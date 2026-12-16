import type { CaptureSession, ProxyStatus } from "@shared/capture";
import { create } from "zustand";

export type StatusFilter = "all" | "success" | "error" | "pending";

interface CaptureState {
  sessions: CaptureSession[];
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

const MAX_SESSIONS = 5000;

export const useCaptureStore = create<CaptureState>((set) => ({
  sessions: [],
  status: null,
  selectedId: null,
  paused: false,
  filterText: "",
  filterMethod: null,
  filterStatus: "all",

  pushSession: (s) =>
    set((state) => {
      const sessions = [...state.sessions, s];
      if (sessions.length > MAX_SESSIONS) {
        sessions.splice(0, sessions.length - MAX_SESSIONS);
      }
      return { sessions };
    }),

  patchSession: (s) =>
    set((state) => ({
      sessions: state.sessions.map((old) => (old.id === s.id ? s : old)),
    })),

  setStatus: (status) => set({ status, paused: status.paused }),

  select: (id) => set({ selectedId: id }),

  clearSessions: () => set({ sessions: [], selectedId: null }),

  setPaused: (paused) => set({ paused }),

  setFilterText: (filterText) => set({ filterText }),
  setFilterMethod: (filterMethod) => set({ filterMethod }),
  setFilterStatus: (filterStatus) => set({ filterStatus }),
}));
