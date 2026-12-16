import { describe, expect, it } from "vitest";
import { buildCurl } from "@/utils/curl";
import type { CaptureSession } from "@shared/capture";

function make(overrides: Partial<CaptureSession> = {}): CaptureSession {
  return {
    id: "x",
    seq: 0,
    startedAt: 0,
    durationMs: null,
    method: "GET",
    url: "https://api.example.com/v1/users",
    host: "api.example.com",
    path: "/v1/users",
    protocol: "https",
    requestHeaders: { host: "api.example.com", "accept-encoding": "identity" },
    requestBody: null,
    requestBodyTruncated: false,
    responseStatus: 200,
    responseStatusText: "OK",
    responseHeaders: {},
    responseBody: null,
    responseBodyTruncated: false,
    error: null,
    clientIP: null,
    ...overrides,
  };
}

describe("buildCurl", () => {
  it("GET：跳过伪头，URL 引号包裹", () => {
    const cmd = buildCurl(make());
    expect(cmd).toContain("curl -X GET");
    expect(cmd).not.toContain("Host:");
    expect(cmd).not.toContain("accept-encoding");
    expect(cmd).toContain(`'https://api.example.com/v1/users'`);
  });

  it("POST：文本 body 进 --data-raw，头保留", () => {
    const cmd = buildCurl(
      make({
        method: "POST",
        requestHeaders: { "content-type": "application/json", "x-token": "t1" },
        requestBody: Buffer.from('{"a":1}').toString("base64"),
      }),
    );
    expect(cmd).toContain("-H 'content-type: application/json'");
    expect(cmd).toContain("-H 'x-token: t1'");
    // JSON body 会被美化展示
    expect(cmd).toContain("--data-raw '{");
    expect(cmd).toContain('"a": 1');
  });

  it("单引号被安全转义", () => {
    const cmd = buildCurl(
      make({
        requestHeaders: { "x-msg": "it's" },
        url: "https://api.example.com/a'b",
      }),
    );
    expect(cmd).toContain(`'x-msg: it'\\''s'`);
    expect(cmd).toContain(`'https://api.example.com/a'\\''b'`);
  });
});
