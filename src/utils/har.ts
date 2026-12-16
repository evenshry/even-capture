// ============================================================
// HAR 1.2 导出/导入 —— 供 Chrome DevTools / Charles / mitmproxy 复用分析
// 纯函数，可独立单测
// ============================================================
import type { CaptureSession } from "@shared/capture";
import { base64ToText, base64ByteSize, contentTypeOf, isTextMime, looksLikeJson, textToBase64 } from "./format";

// —— HAR 导入（回看外部工具导出的包） ——

interface HarEntry {
  startedDateTime?: string;
  time?: number;
  request?: { method?: string; url?: string; headers?: HarHeader[]; postData?: { text?: string } };
  response?: {
    status?: number;
    statusText?: string;
    headers?: HarHeader[];
    content?: { text?: string; encoding?: string };
  };
}

/** 解析 HAR 1.2 文本为会话列表；解析失败返回空数组 */
export function parseHar(text: string): CaptureSession[] {
  let entries: HarEntry[];
  try {
    const har = JSON.parse(text) as { log?: { entries?: HarEntry[] } };
    entries = har?.log?.entries ?? [];
  } catch {
    return [];
  }
  return entries.map((e, i) => {
    const url = e.request?.url ?? "";
    let host = "";
    let path = "/";
    let protocol: "http" | "https" = "http";
    try {
      const u = new URL(url);
      host = u.host;
      path = u.pathname + u.search;
      protocol = u.protocol === "https:" ? "https" : "http";
    } catch {
      /* keep defaults */
    }
    const reqText = e.request?.postData?.text;
    let reqBody: string | null = null;
    if (reqText) {
      // HAR 里 request body 无统一 encoding 字段：合法 base64 且非文本时按 base64 原样收
      reqBody = /^[A-Za-z0-9+/=\s]+$/.test(reqText) && !isProbablyText(reqText) ? reqText.replace(/\s+/g, "") : textToBase64(reqText);
    }
    const resText = e.response?.content?.text;
    let resBody: string | null = null;
    if (resText) {
      resBody = e.response?.content?.encoding === "base64" ? resText : textToBase64(resText);
    }
    return {
      id: `imp-${Date.now().toString(36)}-${i}`,
      seq: i + 1,
      startedAt: e.startedDateTime ? Date.parse(e.startedDateTime) || Date.now() : Date.now(),
      durationMs: e.time ?? null,
      method: (e.request?.method ?? "GET").toUpperCase(),
      url,
      host,
      path,
      protocol,
      requestHeaders: Object.fromEntries((e.request?.headers ?? []).map((h) => [h.name, h.value])),
      requestBody: reqBody,
      requestBodyTruncated: false,
      responseStatus: e.response?.status ?? null,
      responseStatusText: e.response?.statusText ?? null,
      responseHeaders: Object.fromEntries((e.response?.headers ?? []).map((h) => [h.name, h.value])),
      responseBody: resBody,
      responseBodyTruncated: false,
      error: null,
      clientIP: null,
    };
  });
}

/** 启发式：是否像普通文本（几乎全是可打印字符） */
function isProbablyText(s: string): boolean {
  if (s.length === 0) return true;
  let printable = 0;
  for (let i = 0; i < Math.min(s.length, 200); i++) {
    const c = s.charCodeAt(i);
    if ((c >= 0x20 && c < 0x7f) || c === 0x09 || c === 0x0a || c === 0x0d || c > 0x2e7f) printable++;
  }
  return printable / Math.min(s.length, 200) > 0.9;
}

interface HarHeader {
  name: string;
  value: string;
}

export function buildHar(sessions: CaptureSession[], includeBodies = true): string {
  const log = {
    log: {
      version: "1.2",
      creator: { name: "Even Capture", version: "0.1.0" },
      entries: sessions.map((s) => toEntry(s, includeBodies)),
    },
  };
  return JSON.stringify(log, null, 2);
}

function toEntry(s: CaptureSession, includeBodies: boolean) {
  const started = new Date(s.startedAt).toISOString();
  const url = new URL(s.url);
  const queryString = [...url.searchParams.entries()].map(([name, value]) => ({ name, value }));

  const reqHeaders: HarHeader[] = Object.entries(s.requestHeaders).map(([name, value]) => ({ name, value }));
  const resHeaders: HarHeader[] = Object.entries(s.responseHeaders).map(([name, value]) => ({ name, value }));

  const reqBodySize = base64ByteSize(s.requestBody);
  const resBodySize = base64ByteSize(s.responseBody);

  const mimeType = contentTypeOf(s.responseHeaders) ?? "application/octet-stream";
  let contentText: string | undefined;
  let contentEncoding: "base64" | undefined;
  if (includeBodies && s.responseBody) {
    if (isTextMime(mimeType)) {
      const text = base64ToText(s.responseBody);
      if (text !== null) contentText = text;
    }
    if (contentText === undefined) {
      contentText = s.responseBody;
      contentEncoding = "base64";
    }
  }

  const entry = {
    startedDateTime: started,
    time: s.durationMs ?? 0,
    _evenCapture: {
      id: s.id,
      error: s.error,
      requestBodyTruncated: s.requestBodyTruncated,
      responseBodyTruncated: s.responseBodyTruncated,
    } as Record<string, unknown>,
    request: {
      method: s.method,
      url: s.url,
      // 代理内核按 HTTP/1.1 采集
      httpVersion: "HTTP/1.1",
      headers: reqHeaders,
      queryString,
      cookies: [] as unknown[],
      headersSize: -1,
      bodySize: reqBodySize,
      ...(includeBodies && s.requestBody
        ? {
            postData: {
              mimeType: contentTypeOf(s.requestHeaders) ?? "application/octet-stream",
              text: decodeOrBase64(s.requestBody, contentTypeOf(s.requestHeaders)),
            },
          }
        : {}),
    },
    response: {
      status: s.responseStatus ?? 0,
      statusText: s.responseStatusText ?? (s.error ? `ERROR: ${s.error}` : ""),
      httpVersion: "HTTP/1.1",
      headers: resHeaders,
      cookies: [] as unknown[],
      content: {
        size: resBodySize,
        compression: 0,
        mimeType,
        ...(contentText !== undefined ? { text: contentText } : {}),
        ...(contentEncoding ? { encoding: contentEncoding } : {}),
      },
      redirectURL: "",
      headersSize: -1,
      bodySize: resBodySize,
    },
    cache: {},
    timings: {
      send: 0,
      wait: s.durationMs ?? 0,
      receive: 0,
    },
    ...(s.error ? { _error: s.error } : {}),
  };
  return entry;
}

function decodeOrBase64(b64: string, contentType: string | undefined): string {
  if (contentType && isTextMime(contentType)) {
    const text = base64ToText(b64);
    // eslint-disable-next-line no-control-regex -- 二进制嗅探：检查开头是否为控制字节
    if (text !== null && (looksLikeJson(text) || !/^[\x00-\x08\x0e-\x1f]/.test(text))) {
      return text;
    }
  }
  return b64;
}
