// ============================================================
// host 后缀匹配 —— 纯函数，可独立单测
// 主进程（抓包范围/断点/重写规则）与渲染端过滤共用
// ============================================================

/** 归一化：去端口、转小写；IP 与域名统一处理 */
export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase();
  // IPv6 带方括号 [::1]:8080
  const bracketed = /^\[(.+)\](?::\d+)?$/.exec(h);
  if (bracketed) return bracketed[1];
  const colon = h.lastIndexOf(":");
  // 域名/IPv4 可能带端口；裸 IPv6 不处理端口
  if (colon > -1 && !h.includes("]")) h = h.slice(0, colon);
  return h;
}

/**
 * host 是否匹配模式：
 * - "example.com"   精确匹配 example.com 及任意子域
 * - "*.example.com" 仅匹配子域
 * - "1.2.3.4"       精确匹配 IP
 */
export function hostMatches(host: string, pattern: string): boolean {
  const h = normalizeHost(host);
  let p = pattern.trim().toLowerCase();
  if (p.length === 0) return false;
  const wildcard = p.startsWith("*.");
  if (wildcard) p = p.slice(2);
  if (wildcard) return h.endsWith(`.${p}`) && h !== p;
  return h === p || h.endsWith(`.${p}`);
}

/** 任一模式命中即匹配；空数组 = 不匹配 */
export function hostMatchesAny(host: string, patterns: string[]): boolean {
  return patterns.some((p) => hostMatches(host, p));
}
