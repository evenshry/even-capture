import { describe, expect, it } from "vitest";
import { buildHar, parseHar } from "@/utils/har";
import type { CaptureSession } from "@shared/capture";

function makeSession(overrides: Partial<CaptureSession> = {}): CaptureSession {
  return {
    id: "s1",
    seq: 0,
    startedAt: new Date("2026-12-16T06:00:00Z").getTime(),
    durationMs: 123,
    method: "GET",
    url: "https://api.example.com/v1/users?limit=10",
    host: "api.example.com",
    path: "/v1/users?limit=10",
    protocol: "https",
    requestHeaders: { host: "api.example.com", "accept-encoding": "identity" },
    requestBody: null,
    requestBodyTruncated: false,
    responseStatus: 200,
    responseStatusText: "OK",
    responseHeaders: { "content-type": "application/json" },
    responseBody: Buffer.from('{"ok":true}').toString("base64"),
    responseBodyTruncated: false,
    error: null,
    clientIP: "192.168.1.5",
    ...overrides,
  };
}

describe("buildHar", () => {
  it("产出 HAR 1.2 结构，creator 与 entries 齐全", () => {
    const har = JSON.parse(buildHar([makeSession()]));
    expect(har.log.version).toBe("1.2");
    expect(har.log.creator.name).toBe("Even Capture");
    expect(har.log.entries).toHaveLength(1);
  });

  it("entry 关键字段：时间/方法/URL/状态/queryString", () => {
    const har = JSON.parse(buildHar([makeSession()]));
    const entry = har.log.entries[0];
    expect(entry.startedDateTime).toBe("2026-12-16T06:00:00.000Z");
    expect(entry.time).toBe(123);
    expect(entry.request.method).toBe("GET");
    expect(entry.request.url).toBe("https://api.example.com/v1/users?limit=10");
    expect(entry.request.queryString).toEqual([{ name: "limit", value: "10" }]);
    expect(entry.response.status).toBe(200);
  });

  it("JSON 响应体解码为明文文本（不带 base64 encoding）", () => {
    const har = JSON.parse(buildHar([makeSession()]));
    const content = har.log.entries[0].response.content;
    expect(content.mimeType).toBe("application/json");
    expect(content.text).toBe('{"ok":true}');
    expect(content.encoding).toBeUndefined();
  });

  it("二进制响应体走 base64 encoding", () => {
    const bin = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const har = JSON.parse(
      buildHar([makeSession({ responseHeaders: { "content-type": "image/png" }, responseBody: bin })]),
    );
    const content = har.log.entries[0].response.content;
    expect(content.mimeType).toBe("image/png");
    expect(content.text).toBe(bin);
    expect(content.encoding).toBe("base64");
  });

  it("POST 请求体进入 postData；错误会话状态置 0 并带 _error", () => {
    const body = Buffer.from("a=1&b=2").toString("base64");
    const har = JSON.parse(
      buildHar([
        makeSession({
          method: "POST",
          requestBody: body,
          requestHeaders: { "content-type": "application/x-www-form-urlencoded" },
          responseStatus: null,
          responseStatusText: null,
          durationMs: null,
          error: "socket hang up",
        }),
      ]),
    );
    const entry = har.log.entries[0];
    expect(entry.request.postData.text).toBe("a=1&b=2");
    expect(entry.response.status).toBe(0);
    expect(entry._error).toBe("socket hang up");
    expect(entry.time).toBe(0);
  });

  it("truncate 标记透传到 _evenCapture", () => {
    const har = JSON.parse(buildHar([makeSession({ responseBodyTruncated: true })]));
    expect(har.log.entries[0]._evenCapture.responseBodyTruncated).toBe(true);
  });

  it("includeBodies=false 时不携带 body，仅保留大小与 MIME", () => {
    const har = JSON.parse(
      buildHar(
        [
          makeSession({
            method: "POST",
            requestBody: Buffer.from("a=1").toString("base64"),
          }),
        ],
        false,
      ),
    );
    const entry = har.log.entries[0];
    expect(entry.request.postData).toBeUndefined();
    expect(entry.response.content.text).toBeUndefined();
    expect(entry.response.content.encoding).toBeUndefined();
    expect(entry.response.content.mimeType).toBe("application/json");
    expect(entry.response.content.size).toBe(11);
  });

  it("parseHar：明文与 base64 内容都能还原为会话", () => {
    const har = JSON.stringify({
      log: {
        version: "1.2",
        entries: [
          {
            startedDateTime: "2026-12-16T06:00:00.000Z",
            time: 42,
            request: {
              method: "POST",
              url: "https://api.example.com/v1/login?x=1",
              headers: [{ name: "content-type", value: "application/json" }],
              postData: { text: '{"u":"a"}' },
            },
            response: {
              status: 200,
              statusText: "OK",
              headers: [{ name: "content-type", value: "application/json" }],
              content: { text: '{"ok":true}', mimeType: "application/json" },
            },
          },
          {
            request: { method: "GET", url: "https://cdn.example.com/img.png" },
            response: {
              status: 200,
              content: {
                text: Buffer.from([0x89, 0x50]).toString("base64"),
                encoding: "base64",
              },
            },
          },
        ],
      },
    });
    const sessions = parseHar(har);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].method).toBe("POST");
    expect(sessions[0].host).toBe("api.example.com");
    expect(sessions[0].path).toBe("/v1/login?x=1");
    // 明文 request body 被编码为 base64
    expect(Buffer.from(sessions[0].requestBody!, "base64").toString()).toBe('{"u":"a"}');
    // base64 标记的响应体原样保留
    expect(sessions[1].responseBody).toBe(Buffer.from([0x89, 0x50]).toString("base64"));
  });

  it("parseHar：损坏输入返回空数组", () => {
    expect(parseHar("not-json{")).toEqual([]);
    expect(parseHar("{}")).toEqual([]);
  });
});
