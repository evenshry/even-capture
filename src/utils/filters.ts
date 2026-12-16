// ============================================================
// 会话列表过滤 —— 纯函数，可独立单测
// 支持过滤语法：host:xxx path:xxx method:GET status:404 body:xxx，
// 其余 token 作为自由文本；另支持隐藏主机与静态资源降噪
// ============================================================
import type { CaptureSession } from "@shared/capture";
import { hostMatchesAny } from "@shared/hostMatch";
import type { StatusFilter } from "@/store/useCaptureStore";
import { base64ToText } from "./format";

export function statusClassOf(s: CaptureSession): "pending" | "success" | "redirect" | "clientError" | "serverError" | "error" {
  if (s.error) return "error";
  if (s.responseStatus === null) return "pending";
  if (s.responseStatus < 300) return "success";
  if (s.responseStatus < 400) return "redirect";
  if (s.responseStatus < 500) return "clientError";
  return "serverError";
}

/** 会话是否算"失败"（出错或 4xx/5xx），store 的 stats 增量统计共用此判定 */
export function isFailedSession(s: CaptureSession): boolean {
  return s.error !== null || (s.responseStatus !== null && s.responseStatus >= 400);
}

// —— 过滤语法 ——

export interface ParsedQuery {
  free: string[];
  host: string[];
  path: string[];
  method: string[];
  status: number[];
  body: string[];
}

const QUERY_KEYS = ["host", "path", "method", "status", "body"] as const;

export function parseQuery(query: string): ParsedQuery {
  const out: ParsedQuery = { free: [], host: [], path: [], method: [], status: [], body: [] };
  for (const token of query.trim().split(/\s+/).filter(Boolean)) {
    const idx = token.indexOf(":");
    if (idx > 0) {
      const key = token.slice(0, idx).toLowerCase();
      const value = token.slice(idx + 1);
      if ((QUERY_KEYS as readonly string[]).includes(key) && value.length > 0) {
        if (key === "status") {
          const n = Number.parseInt(value, 10);
          if (!Number.isNaN(n)) out.status.push(n);
        } else {
          out[key as Exclude<(typeof QUERY_KEYS)[number], "status">].push(value.toLowerCase());
        }
        continue;
      }
    }
    out.free.push(token.toLowerCase());
  }
  return out;
}

/** body 全文搜索缓存（body: token 专用，避免每次按键重复解码） */
const bodySearchCache = new Map<string, string | null>();

function bodySearchText(s: CaptureSession): string | null {
  const b64 = s.responseBody;
  if (!b64 || b64.length > 400_000) return null; // 太大的 body 不参与搜索
  const key = `${s.id}:${b64.length}`;
  const cached = bodySearchCache.get(key);
  if (cached !== undefined) return cached;
  const text = base64ToText(b64);
  if (bodySearchCache.size > 500) bodySearchCache.clear();
  bodySearchCache.set(key, text);
  return text;
}

/** 静态资源（降噪开关过滤目标） */
const STATIC_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|woff2?|ttf|otf|eot|mp4|mp3|webm|wav)(\?|$)/i;

export function isStaticResource(s: CaptureSession): boolean {
  return STATIC_EXT_RE.test(s.path);
}

export interface FilterOptions {
  query: string;
  method: string | null;
  status: StatusFilter;
  hiddenHosts: string[];
  hideStatic: boolean;
}

export function filterSessions(sessions: CaptureSession[], opts: FilterOptions): CaptureSession[] {
  const parsed = parseQuery(opts.query);
  return sessions.filter((s) => {
    if (opts.method && s.method !== opts.method) return false;
    if (opts.status !== "all" && statusClassOf(s) !== opts.status) return false;
    if (opts.hideStatic && isStaticResource(s)) return false;
    if (opts.hiddenHosts.length > 0 && hostMatchesAny(s.host, opts.hiddenHosts)) return false;

    for (const h of parsed.host) {
      if (!s.host.toLowerCase().includes(h)) return false;
    }
    for (const p of parsed.path) {
      if (!s.path.toLowerCase().includes(p)) return false;
    }
    for (const m of parsed.method) {
      if (s.method.toLowerCase() !== m) return false;
    }
    for (const n of parsed.status) {
      if (s.responseStatus !== n) return false;
    }
    for (const b of parsed.body) {
      const text = bodySearchText(s);
      if (text === null || !text.toLowerCase().includes(b)) return false;
    }
    for (const f of parsed.free) {
      const haystack = `${s.method} ${s.url} ${s.host}${s.path}`.toLowerCase();
      if (!haystack.includes(f)) return false;
    }
    return true;
  });
}
