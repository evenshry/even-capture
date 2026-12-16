// ============================================================
// HAR 1.2 导出 —— 供 Chrome DevTools / Charles / mitmproxy 复用分析
// 纯函数，可独立单测
// ============================================================
import type { CaptureSession } from "@shared/capture";
import { base64ToText, base64ByteSize, contentTypeOf, isTextMime, looksLikeJson } from "./format";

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
