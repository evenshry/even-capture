// ============================================================
// 会话列表过滤 —— 纯函数，可独立单测
// ============================================================
import type { CaptureSession } from "@shared/capture";
import type { StatusFilter } from "@/store/useCaptureStore";
import { base64ByteSize } from "./format";

export function statusClassOf(s: CaptureSession): "pending" | "success" | "redirect" | "clientError" | "serverError" | "error" {
  if (s.error) return "error";
  if (s.responseStatus === null) return "pending";
  if (s.responseStatus < 300) return "success";
  if (s.responseStatus < 400) return "redirect";
  if (s.responseStatus < 500) return "clientError";
  return "serverError";
}

export function filterSessions(
  sessions: CaptureSession[],
  opts: { text: string; method: string | null; status: StatusFilter },
): CaptureSession[] {
  const text = opts.text.trim().toLowerCase();
  return sessions.filter((s) => {
    if (opts.method && s.method !== opts.method) return false;
    if (opts.status !== "all" && statusClassOf(s) !== opts.status) return false;
    if (text) {
      const haystack = `${s.method} ${s.url} ${s.host}${s.path}`.toLowerCase();
      if (!haystack.includes(text)) return false;
    }
    return true;
  });
}

export function summarize(sessions: CaptureSession[]): { total: number; errors: number; bytes: number } {
  let errors = 0;
  let bytes = 0;
  for (const s of sessions) {
    if (s.error || (s.responseStatus !== null && s.responseStatus >= 400)) errors++;
    bytes += base64ByteSize(s.responseBody);
  }
  return { total: sessions.length, errors, bytes };
}
