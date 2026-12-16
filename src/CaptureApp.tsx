import { useEffect, useState } from "react";
import AppHeader from "@/components/AppHeader";
import SessionList from "@/views/SessionList";
import SessionDetail from "@/views/SessionDetail";
import OnboardingDrawer from "@/views/OnboardingDrawer";
import { useCaptureStore } from "@/store/useCaptureStore";
import "./CaptureApp.scss";

// 抓包主界面：头部（状态/系统代理/导出）+ 会话列表 + 详情 + 证书引导抽屉
const CaptureApp = () => {
  const pushSession = useCaptureStore((s) => s.pushSession);
  const patchSession = useCaptureStore((s) => s.patchSession);
  const setStatus = useCaptureStore((s) => s.setStatus);
  const sessions = useCaptureStore((s) => s.sessions);
  const selectedId = useCaptureStore((s) => s.selectedId);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  useEffect(() => {
    const unsubs = [
      window.ecap.onSessionNew(pushSession),
      window.ecap.onSessionUpdate(patchSession),
      window.ecap.onStatus(setStatus),
    ];
    void window.ecap.getStatus().then(setStatus);
    return () => unsubs.forEach((u) => u());
    // 事件订阅只挂一次；store action 引用稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = sessions.find((s) => s.id === selectedId) ?? null;

  return (
    <div className="capture-app">
      <AppHeader onOpenOnboarding={() => setOnboardingOpen(true)} />
      <div className="capture-app__body">
        <SessionList />
        {selected && <SessionDetail session={selected} />}
      </div>
      <OnboardingDrawer open={onboardingOpen} onClose={() => setOnboardingOpen(false)} />
    </div>
  );
};

export default CaptureApp;
