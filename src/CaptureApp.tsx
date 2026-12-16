import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "antd";
import AppHeader from "@/components/AppHeader";
import SessionList from "@/views/SessionList";
import SessionDetail from "@/views/SessionDetail";
import OnboardingDrawer from "@/views/OnboardingDrawer";
import BreakpointModal from "@/views/BreakpointModal";
import type { BreakpointHold, CaptureSession } from "@shared/capture";
import { useCaptureStore } from "@/store/useCaptureStore";
import { useFilteredSessions } from "@/hooks/useFilteredSessions";
import "./CaptureApp.scss";

const SPLIT_KEY = "ecap.split.v1";
const MIN_LIST_WIDTH = 420;
const MIN_DETAIL_WIDTH = 360;

// 抓包主界面：头部 + 会话列表 + 可拖拽分割的详情 + 证书引导 + 断点裁决
const CaptureApp = () => {
  const pushSession = useCaptureStore((s) => s.pushSession);
  const patchSession = useCaptureStore((s) => s.patchSession);
  const setStatus = useCaptureStore((s) => s.setStatus);
  const replaceSessions = useCaptureStore((s) => s.replaceSessions);
  const select = useCaptureStore((s) => s.select);
  const selectedId = useCaptureStore((s) => s.selectedId);
  const sessions = useCaptureStore((s) => s.sessions);
  const settings = useCaptureStore((s) => s.settings);
  const status = useCaptureStore((s) => s.status);
  const filtered = useFilteredSessions();

  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [holds, setHolds] = useState<BreakpointHold[]>([]);
  const [listWidth, setListWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(SPLIT_KEY));
    return saved > MIN_LIST_WIDTH ? saved : 620;
  });
  const dragging = useRef(false);

  useEffect(() => {
    const unsubs = [
      window.ecap.onSessionNew(pushSession),
      window.ecap.onSessionUpdate(patchSession),
      window.ecap.onStatus(setStatus),
      window.ecap.onHistoryLoaded((list: CaptureSession[]) => replaceSessions(list)),
      window.ecap.onBreakpointHold((h: BreakpointHold) => setHolds((prev) => [...prev, h])),
    ];
    // 重启恢复：加载持久化的最近会话（失败不影响抓包）
    void window.ecap
      .getSessions()
      .then((list: CaptureSession[]) => {
        if (list.length > 0 && useCaptureStore.getState().sessions.length === 0) {
          replaceSessions(list);
        }
      })
      .catch(() => undefined);
    // 本地设置同步给主进程
    void window.ecap.setScope(settings.scope);
    void window.ecap.setThrottle(settings.throttle);
    void window.ecap.setUpstreamProxy(settings.upstream);
    void window.ecap.setBreakpoints(settings.breakpoints);
    void window.ecap.setRewriteRules(settings.rewriteRules);
    return () => unsubs.forEach((u) => u());
    // 事件订阅只挂一次；store action 引用稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 键盘导航：↑↓ 在过滤后的列表中移动选中；Cmd/Ctrl+K 聚焦搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("ecap:focus-search"));
        return;
      }
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
      e.preventDefault();
      if (filtered.length === 0) return;
      const idx = filtered.findIndex((s) => s.id === selectedId);
      const next =
        e.key === "ArrowDown"
          ? Math.min(filtered.length - 1, idx + 1)
          : Math.max(0, idx <= 0 ? 0 : idx - 1);
      select(filtered[next].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, selectedId, select]);

  // 分栏拖拽
  const startDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    const container = document.querySelector(".capture-app__body") as HTMLElement | null;
    const onMove = (ev: MouseEvent): void => {
      if (!dragging.current || !container) return;
      const width = Math.min(
        container.clientWidth - MIN_DETAIL_WIDTH,
        Math.max(MIN_LIST_WIDTH, ev.clientX - container.getBoundingClientRect().left),
      );
      setListWidth(width);
    };
    const onUp = (): void => {
      dragging.current = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      localStorage.setItem(SPLIT_KEY, String(listWidthRef.current));
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, []);
  const listWidthRef = useRef(listWidth);
  listWidthRef.current = listWidth;

  const selected = sessions.find((s) => s.id === selectedId) ?? null;
  const proxyError = status && !status.running ? status.error ?? "代理未启动" : null;

  return (
    <div className="capture-app">
      <AppHeader onOpenOnboarding={() => setOnboardingOpen(true)} />
      {proxyError && (
        <Alert
          type="error"
          showIcon
          banner
          message={`代理异常：${proxyError}`}
          description="请重启应用，或检查端口占用后重试"
        />
      )}
      <div className="capture-app__body">
        <div className="capture-app__list" style={{ width: selected ? listWidth : "100%" }}>
          <SessionList />
        </div>
        {selected && (
          <>
            <div className="capture-app__splitter" onMouseDown={startDrag} />
            <SessionDetail session={selected} />
          </>
        )}
      </div>
      <OnboardingDrawer open={onboardingOpen} onClose={() => setOnboardingOpen(false)} />
      <BreakpointModal
        hold={holds[0] ?? null}
        onClose={() => setHolds((prev) => prev.slice(1))}
      />
    </div>
  );
};

export default CaptureApp;
