import { useMemo } from "react";
import type { CaptureSession } from "@shared/capture";
import { useCaptureStore } from "@/store/useCaptureStore";
import { filterSessions } from "@/utils/filters";

/** 会话列表与键盘导航共用的过滤选择器 */
export function useFilteredSessions(): CaptureSession[] {
  const sessions = useCaptureStore((s) => s.sessions);
  const query = useCaptureStore((s) => s.query);
  const filterMethod = useCaptureStore((s) => s.filterMethod);
  const filterStatus = useCaptureStore((s) => s.filterStatus);
  const settings = useCaptureStore((s) => s.settings);

  return useMemo(
    () =>
      filterSessions(sessions, {
        query,
        method: filterMethod,
        status: filterStatus,
        hiddenHosts: settings.hiddenHosts,
        hideStatic: settings.hideStatic,
      }),
    [sessions, query, filterMethod, filterStatus, settings],
  );
}
