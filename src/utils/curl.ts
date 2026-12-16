// ============================================================
// 会话 → cURL 命令（POSIX shell 引用规则）
// ============================================================
import type { CaptureSession } from "@shared/capture";
import { bodyDisplayText, contentTypeOf } from "./format";

/** 代理/传输层伪头不进 cURL */
const SKIP_HEADERS = new Set(["host", "content-length", "connection", "accept-encoding", "proxy-connection"]);

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function buildCurl(s: CaptureSession): string {
  const lines = [`curl -X ${s.method}`];
  for (const [k, v] of Object.entries(s.requestHeaders)) {
    if (SKIP_HEADERS.has(k.toLowerCase())) continue;
    lines.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  }
  if (s.requestBody) {
    const text = bodyDisplayText(contentTypeOf(s.requestHeaders), s.requestBody);
    if (text !== null) {
      lines.push(`--data-raw ${shellQuote(text)}`);
    } else {
      lines.push(`--data-binary @body.bin`);
      lines.push(`# 二进制 body：先用详情面板「保存 body」导出，再替换 body.bin`);
    }
  }
  lines.push(shellQuote(s.url));
  return lines.join(" \\\n  ");
}
