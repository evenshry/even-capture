import { describe, expect, it } from "vitest";
import {
  filterSessions,
  isFailedSession,
  isStaticResource,
  parseQuery,
  statusClassOf,
} from "@/utils/filters";
import { hostMatches, hostMatchesAny } from "@shared/hostMatch";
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

describe("parseQuery", () => {
  it("拆分 key:value 与自由文本", () => {
    const q = parseQuery("host:api.example.com status:404 free word");
    expect(q.host).toEqual(["api.example.com"]);
    expect(q.status).toEqual([404]);
    expect(q.free).toEqual(["free", "word"]);
  });
  it("未知 key 当作自由文本", () => {
    expect(parseQuery("foo:bar").free).toEqual(["foo:bar"]);
  });
  it("非法 status 被丢弃", () => {
    expect(parseQuery("status:abc").status).toEqual([]);
  });
});

describe("filterSessions", () => {
  const sessions = [
    make({ id: "1", method: "GET", responseStatus: 200 }),
    make({ id: "2", method: "POST", url: "https://api.example.com/v1/login", path: "/v1/login", responseStatus: 404 }),
    make({ id: "3", method: "GET", responseStatus: null }),
    make({ id: "4", method: "GET", error: "hang up" }),
    make({ id: "5", host: "static.example.com", url: "https://static.example.com/app.js", path: "/app.js", responseStatus: 200 }),
  ];
  const base = { query: "", method: null as string | null, status: "all" as const, hiddenHosts: [] as string[], hideStatic: false };

  it("按方法过滤", () => {
    expect(filterSessions(sessions, { ...base, method: "POST" }).map((s) => s.id)).toEqual(["2"]);
  });

  it("按状态过滤（含独立 error 分类）", () => {
    expect(filterSessions(sessions, { ...base, status: "error" }).map((s) => s.id)).toEqual(["4"]);
    expect(filterSessions(sessions, { ...base, status: "pending" }).map((s) => s.id)).toEqual(["3"]);
    expect(filterSessions(sessions, { ...base, status: "success" }).map((s) => s.id)).toEqual(["1", "5"]);
  });

  it("自由文本过滤（url 子串，大小写不敏感）", () => {
    expect(filterSessions(sessions, { ...base, query: "LOGIN" }).map((s) => s.id)).toEqual(["2"]);
    expect(filterSessions(sessions, { ...base, query: "api.example" }).map((s) => s.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("语法过滤：host: / path: / status:", () => {
    // id4 虽然 status 为 200 但带 error，status:200 仍命中（status token 只看状态码）
    expect(filterSessions(sessions, { ...base, query: "host:api.example.com status:200" }).map((s) => s.id)).toEqual(["1", "4"]);
    expect(filterSessions(sessions, { ...base, query: "path:/v1/login" }).map((s) => s.id)).toEqual(["2"]);
  });

  it("语法过滤：body: 搜索响应体", () => {
    const s = make({
      id: "6",
      responseBody: Buffer.from('{"userId": "u1"}').toString("base64"),
      responseHeaders: { "content-type": "application/json" },
    });
    expect(filterSessions([s], { ...base, query: "body:userid" }).map((x) => x.id)).toEqual(["6"]);
    expect(filterSessions([s], { ...base, query: "body:notfound" }).map((x) => x.id)).toEqual([]);
  });

  it("隐藏主机", () => {
    expect(
      filterSessions(sessions, { ...base, hiddenHosts: ["static.example.com"] }).map((s) => s.id),
    ).toEqual(["1", "2", "3", "4"]);
  });

  it("静态资源降噪", () => {
    expect(filterSessions(sessions, { ...base, hideStatic: true }).map((s) => s.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("isStaticResource", () => {
    expect(isStaticResource(make({ path: "/static/app.js?v=1" }))).toBe(true);
    expect(isStaticResource(make({ path: "/v1/users" }))).toBe(false);
  });
});

describe("hostMatches（shared）", () => {
  it("后缀匹配含子域", () => {
    expect(hostMatches("api.example.com", "example.com")).toBe(true);
    expect(hostMatches("example.com", "example.com")).toBe(true);
    expect(hostMatches("notexample.com", "example.com")).toBe(false);
  });
  it("通配符仅匹配子域", () => {
    expect(hostMatches("a.example.com", "*.example.com")).toBe(true);
    expect(hostMatches("example.com", "*.example.com")).toBe(false);
  });
  it("带端口与 IP", () => {
    expect(hostMatches("api.example.com:8080", "example.com")).toBe(true);
    expect(hostMatchesAny("192.168.1.5", ["192.168.1.5"])).toBe(true);
  });
});
