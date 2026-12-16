import { describe, expect, it } from "vitest";
import {
  base64ToText,
  bodyDisplayText,
  bodyKind,
  contentTypeOf,
  formatBytes,
  formatDuration,
  formatTime,
  isImageMime,
  isTextMime,
} from "@/utils/format";

describe("formatBytes", () => {
  it("B / KB / MB 三级", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.00 MB");
    expect(formatBytes(-1)).toBe("-");
  });
});

describe("formatDuration", () => {
  it("ms / s / m 三级", () => {
    expect(formatDuration(250)).toBe("250 ms");
    expect(formatDuration(1500)).toBe("1.50 s");
    expect(formatDuration(125_000)).toBe("2m 5s");
    expect(formatDuration(null)).toBe("-");
  });
});

describe("formatTime", () => {
  it("HH:mm:ss.mmm", () => {
    const d = new Date(2026, 11, 16, 9, 5, 3, 42);
    expect(formatTime(d.getTime())).toBe("09:05:03.042");
  });
});

describe("mime 判定", () => {
  it("text / json / image", () => {
    expect(isTextMime("application/json; charset=utf-8")).toBe(true);
    expect(isTextMime("text/html")).toBe(true);
    expect(isTextMime("application/octet-stream")).toBe(false);
    expect(isImageMime("image/png")).toBe(true);
    expect(isImageMime("image/svg+xml")).toBe(true);
    expect(isImageMime("text/plain")).toBe(false);
  });
});

describe("base64ToText", () => {
  it("utf8 正常解码", () => {
    expect(base64ToText(Buffer.from("你好 world").toString("base64"))).toBe("你好 world");
  });
  it("非法 utf8 返回 null", () => {
    expect(base64ToText(Buffer.from([0xff, 0xfe, 0x00]).toString("base64"))).toBeNull();
  });
});

describe("bodyKind", () => {
  it("empty / json / text / image / binary", () => {
    const b64 = (s: string): string => Buffer.from(s).toString("base64");
    expect(bodyKind("application/json", b64('{"a":1}'))).toBe("json");
    expect(bodyKind("text/plain", b64("hello"))).toBe("text");
    expect(bodyKind("image/gif", b64("whatever"))).toBe("image");
    expect(bodyKind("application/octet-stream", b64("hello"))).toBe("binary");
    expect(bodyKind("application/json", null)).toBe("empty");
    expect(bodyKind("application/json", "")).toBe("empty");
  });
});

describe("bodyDisplayText", () => {
  it("json 美化缩进", () => {
    const b64 = Buffer.from('{"a":1,"b":[2,3]}').toString("base64");
    expect(bodyDisplayText("application/json", b64)).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
  });
  it("text 原样返回", () => {
    const b64 = Buffer.from("plain text").toString("base64");
    expect(bodyDisplayText("text/plain", b64)).toBe("plain text");
  });
  it("binary 返回 null", () => {
    const b64 = Buffer.from([0x00, 0x01]).toString("base64");
    expect(bodyDisplayText("application/octet-stream", b64)).toBeNull();
  });
});

describe("contentTypeOf", () => {
  it("大小写不敏感取 content-type", () => {
    expect(contentTypeOf({ "Content-Type": "application/json" })).toBe("application/json");
    expect(contentTypeOf({ "x-other": "1" })).toBeUndefined();
  });
});
