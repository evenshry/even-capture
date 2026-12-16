import { describe, expect, it } from "vitest";
import { filterSessions, isFailedSession, statusClassOf } from "@/utils/filters";
import type { CaptureSession } from "@shared/capture";

function make(overrides: Partial<CaptureSession> = {}): CaptureSession {
  return {
    id: "x",
    startedAt: 0,
    durationMs: null,
    method: "GET",
    url: "https://api.example.com/v1/users",
    host: "api.example.com",
    path: "/v1/users",
    protocol: "https",
    requestHeaders: {},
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

describe("statusClassOf", () => {
  it("pending / success / redirect / clientError / serverError / error", () => {
    expect(statusClassOf(make({ responseStatus: null }))).toBe("pending");
    expect(statusClassOf(make({ responseStatus: 200 }))).toBe("success");
    expect(statusClassOf(make({ responseStatus: 301 }))).toBe("redirect");
    expect(statusClassOf(make({ responseStatus: 404 }))).toBe("clientError");
    expect(statusClassOf(make({ responseStatus: 502 }))).toBe("serverError");
    expect(statusClassOf(make({ error: "boom" }))).toBe("error");
  });
});

describe("filterSessions", () => {
  const sessions = [
    make({ id: "1", method: "GET", responseStatus: 200 }),
    make({ id: "2", method: "POST", url: "https://api.example.com/v1/login", path: "/v1/login", responseStatus: 404 }),
    make({ id: "3", method: "GET", responseStatus: null }),
    make({ id: "4", method: "GET", error: "hang up" }),
  ];

  it("按方法过滤", () => {
    expect(filterSessions(sessions, { text: "", method: "POST", status: "all" }).map((s) => s.id)).toEqual(["2"]);
  });

  it("按状态过滤", () => {
    expect(filterSessions(sessions, { text: "", method: null, status: "error" }).map((s) => s.id)).toEqual(["4"]);
    expect(filterSessions(sessions, { text: "", method: null, status: "pending" }).map((s) => s.id)).toEqual(["3"]);
    expect(filterSessions(sessions, { text: "", method: null, status: "success" }).map((s) => s.id)).toEqual(["1"]);
  });

  it("按文本过滤（url 子串，大小写不敏感）", () => {
    expect(filterSessions(sessions, { text: "LOGIN", method: null, status: "all" }).map((s) => s.id)).toEqual(["2"]);
    expect(filterSessions(sessions, { text: "api.example", method: null, status: "all" }).map((s) => s.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("组合过滤", () => {
    expect(
      filterSessions(sessions, { text: "example", method: "GET", status: "all" }).map((s) => s.id),
    ).toEqual(["1", "3", "4"]);
  });
});

describe("isFailedSession", () => {
  it("错误或 4xx/5xx 算失败，其余不算", () => {
    expect(isFailedSession(make({ error: "boom" }))).toBe(true);
    expect(isFailedSession(make({ responseStatus: 404 }))).toBe(true);
    expect(isFailedSession(make({ responseStatus: 502 }))).toBe(true);
    expect(isFailedSession(make({ responseStatus: null }))).toBe(false);
    expect(isFailedSession(make({ responseStatus: 200 }))).toBe(false);
    expect(isFailedSession(make({ responseStatus: 301 }))).toBe(false);
  });
});
