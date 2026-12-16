// ============================================================
// 展示层纯函数：字节/耗时格式化、body 解码与类型判定
// ============================================================

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "-";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function formatTime(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number, w = 2): string => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** base64 字符串对应的原始字节数（计入 padding 修正） */
export function base64ByteSize(b64: string | null | undefined): number {
  if (!b64) return 0;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

const METHOD_CLASS: Record<string, string> = {
  GET: "m-get",
  POST: "m-post",
  PUT: "m-put",
  DELETE: "m-delete",
  PATCH: "m-patch",
  HEAD: "m-head",
  OPTIONS: "m-options",
  CONNECT: "m-connect",
};

/** HTTP 方法 → 列表/详情共用的配色类名 */
export function methodClassOf(method: string): string {
  return METHOD_CLASS[method.toUpperCase()] ?? "m-other";
}

const TEXT_MIME_RE = /^(text\/|application\/(json|javascript|xml|.*\+json|.*\+xml|x-www-form-urlencoded|graphql))/i;

export function isTextMime(contentType: string | undefined | null): boolean {
  if (!contentType) return false;
  return TEXT_MIME_RE.test(contentType.trim());
}

export function isImageMime(contentType: string | undefined | null): boolean {
  if (!contentType) return false;
  return /^image\//i.test(contentType.trim());
}

/** base64 → utf8 文本；非法 utf8 时返回 null */
export function base64ToText(b64: string): string | null {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** utf8 文本 → base64 */
export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export type BodyKind = "empty" | "json" | "text" | "image" | "binary";

/** 根据 content-type + base64 body 判定展示方式 */
export function bodyKind(contentType: string | undefined | null, bodyB64: string | null): BodyKind {
  if (!bodyB64 || bodyB64.length === 0) return "empty";
  if (isImageMime(contentType)) return "image";
  if (isTextMime(contentType)) {
    const text = base64ToText(bodyB64);
    if (text === null) return "binary";
    if (contentType && /json/i.test(contentType) && looksLikeJson(text)) return "json";
    return "text";
  }
  return "binary";
}

export function looksLikeJson(text: string): boolean {
  const t = text.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

/** body 展示文本：json 美化、text 原样、binary 提示 */
export function bodyDisplayText(contentType: string | undefined | null, bodyB64: string | null): string | null {
  const kind = bodyKind(contentType, bodyB64);
  if (kind === "json" || kind === "text") {
    const text = base64ToText(bodyB64!)!;
    if (kind === "json") {
      try {
        return JSON.stringify(JSON.parse(text.trim()), null, 2);
      } catch {
        return text;
      }
    }
    return text;
  }
  return null;
}

export function contentTypeOf(headers: Record<string, string>): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === "content-type");
  return key ? headers[key] : undefined;
}
