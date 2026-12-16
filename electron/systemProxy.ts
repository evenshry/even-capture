// ============================================================
// 系统代理接管/恢复 —— 产品级开关
// - macOS：networksetup 对所有「有 IP 的网络服务」设置 web + secure web 代理
// - Windows：注册表 HKCU Internet Settings（ProxyEnable / ProxyServer）
// - 开启前把旧状态快照存 userData/system-proxy-backup.json，关闭时优先恢复快照
// - 快照文件是"是否处于接管态"的唯一事实来源：存在 = 已接管（含崩溃恢复场景）
// - 仅响应用户的显式开关，不做任何"自动代理"
// ============================================================
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { SystemProxyResult } from "../shared/capture";

interface ProxySnapshot {
  platform: string;
  entries: Record<string, string>; // 服务名 -> 恢复命令描述（mac）；Windows 存旧 ProxyServer/ProxyEnable
}

let backupDir: string | null = null;

/** 由 main 进程在启动时注入 userData 目录（Windows 不能沿用硬编码的 mac 路径） */
export function initSystemProxyBackupDir(dir: string): void {
  backupDir = dir;
}

function backupFile(): string {
  // 未初始化时回退到 mac 默认 userData 路径，保持旧行为
  return path.join(
    backupDir ?? path.join(os.homedir(), "Library", "Application Support", "even-capture"),
    "system-proxy-backup.json",
  );
}

function readSnapshot(): ProxySnapshot | null {
  try {
    const raw = fs.readFileSync(backupFile(), "utf-8");
    const parsed = JSON.parse(raw) as ProxySnapshot;
    return parsed.platform === process.platform ? parsed : null;
  } catch {
    return null;
  }
}

function writeSnapshot(snap: ProxySnapshot): void {
  try {
    fs.mkdirSync(path.dirname(backupFile()), { recursive: true });
    fs.writeFileSync(backupFile(), JSON.stringify(snap, null, 2), "utf-8");
  } catch {
    /* 快照失败不阻塞主流程 */
  }
}

function clearSnapshot(): void {
  try {
    fs.rmSync(backupFile(), { force: true });
  } catch {
    /* ignore */
  }
}

/** 系统代理当前是否被本应用接管（快照文件存在 = 是） */
export function isSystemProxyTakenOver(): boolean {
  return readSnapshot() !== null;
}

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err && typeof (err as NodeJS.ErrnoException).code === "number" ? ((err as unknown as { code: number }).code as number) : err ? -1 : 0;
      // networksetup 设置成功时也会带 stderr 输出，不能只看 stderr
      resolve({ code: err && !stdout ? (code === 0 ? 1 : code) : 0, stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}

// —— macOS ——

async function macActiveServices(): Promise<string[]> {
  const { stdout } = await run("networksetup", ["-listallnetworkservices"]);
  const services = stdout
    .split("\n")
    .slice(1) // 第一行是标题（带星号说明）
    .map((s) => s.replace(/^\*/, "").trim())
    .filter((s) => s.length > 0);

  const active: string[] = [];
  for (const svc of services) {
    const info = await run("networksetup", ["-getinfo", svc]);
    const ipLine = info.stdout.split("\n").find((l) => l.startsWith("IP address"));
    if (ipLine && !/none|not available/i.test(ipLine)) {
      active.push(svc);
    }
  }
  return active;
}

async function macEnable(host: string, port: number): Promise<SystemProxyResult> {
  // 已处于接管态（如重复开启、或上次崩溃后重启）时不覆盖快照，
  // 否则用户开启本应用前的原始代理设置将永久丢失
  const already = readSnapshot();
  if (!already) {
    const services = await macActiveServices();
    if (services.length === 0) {
      return { ok: false, detail: "未找到有 IP 的网络服务，无法设置系统代理", enabled: false };
    }

    // 开启前快照：记录每个服务此前的 web/secure 代理状态，供关闭时恢复
    const snapshot: ProxySnapshot = { platform: process.platform, entries: {} };
    for (const svc of services) {
      const web = await run("networksetup", ["-getwebproxy", svc]);
      const secure = await run("networksetup", ["-getsecurewebproxy", svc]);
      snapshot.entries[svc] = JSON.stringify({
        webEnabled: /Enabled:\s*Yes/.test(web.stdout),
        webServer: (/Server:\s*(\S+)/.exec(web.stdout)?.[1]) ?? "",
        webPort: (/Port:\s*(\d+)/.exec(web.stdout)?.[1]) ?? "0",
        secureEnabled: /Enabled:\s*Yes/.test(secure.stdout),
        secureServer: (/Server:\s*(\S+)/.exec(secure.stdout)?.[1]) ?? "",
        securePort: (/Port:\s*(\d+)/.exec(secure.stdout)?.[1]) ?? "0",
      });
    }
    writeSnapshot(snapshot);
  }

  const services = await macActiveServices();
  const failures: string[] = [];
  for (const svc of services) {
    const r1 = await run("networksetup", ["-setwebproxy", svc, host, String(port)]);
    const r2 = await run("networksetup", ["-setsecurewebproxy", svc, host, String(port)]);
    if (r1.code !== 0 || r2.code !== 0) failures.push(svc);
  }
  if (failures.length > 0) {
    // 保留快照：部分服务可能已设置成功，关闭时仍能按快照恢复原状
    return { ok: false, detail: `以下服务设置失败：${failures.join("、")}`, enabled: readSnapshot() !== null };
  }
  return { ok: true, detail: `已接管系统代理（${services.join("、")} → ${host}:${port}）`, enabled: true };
}

async function macDisable(): Promise<SystemProxyResult> {
  // 未接管过（无快照）绝不能动用户的代理设置——此时点"关闭"应是无操作，
  // 否则会把用户自己配置的代理一并清掉
  if (!readSnapshot()) {
    return { ok: true, detail: "系统代理未被本应用接管，无需恢复", enabled: false };
  }
  const services = await macActiveServices();
  if (services.length === 0) {
    return { ok: false, detail: "未找到有 IP 的网络服务", enabled: readSnapshot() !== null };
  }

  const snap = readSnapshot();
  const failures: string[] = [];
  for (const svc of services) {
    const prev = snap?.entries[svc];
    const results = prev
      ? await (async (): Promise<{ code: number }[]> => {
          // 优先恢复快照里用户此前的代理设置
          const old = JSON.parse(prev) as {
            webEnabled: boolean; webServer: string; webPort: string;
            secureEnabled: boolean; secureServer: string; securePort: string;
          };
          const r1 = old.webEnabled && old.webServer
            ? await run("networksetup", ["-setwebproxy", svc, old.webServer, old.webPort])
            : await run("networksetup", ["-setwebproxystate", svc, "off"]);
          const r2 = old.secureEnabled && old.secureServer
            ? await run("networksetup", ["-setsecurewebproxy", svc, old.secureServer, old.securePort])
            : await run("networksetup", ["-setsecurewebproxystate", svc, "off"]);
          return [r1, r2];
        })()
      : [
          await run("networksetup", ["-setwebproxystate", svc, "off"]),
          await run("networksetup", ["-setsecurewebproxystate", svc, "off"]),
        ];
    if (results.some((r) => r.code !== 0)) failures.push(svc);
  }
  clearSnapshot();
  if (failures.length > 0) {
    return { ok: false, detail: `以下服务恢复失败：${failures.join("、")}`, enabled: false };
  }
  return { ok: true, detail: "已恢复系统代理原状", enabled: false };
}

// —— Windows ——

const REG_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";

async function winEnable(host: string, port: number): Promise<SystemProxyResult> {
  // 已处于接管态时不覆盖快照（理由同 macEnable）
  if (!readSnapshot()) {
    const q = await run("reg", ["query", REG_KEY, "/v", "ProxyEnable"]);
    const oldEnable = /ProxyEnable\s+REG_DWORD\s+0x1/.test(q.stdout);
    const q2 = await run("reg", ["query", REG_KEY, "/v", "ProxyServer"]);
    const oldServer = (/ProxyServer\s+REG_\S+\s+(\S+)/.exec(q2.stdout)?.[1]) ?? "";
    writeSnapshot({ platform: process.platform, entries: { proxy: JSON.stringify({ oldEnable, oldServer }) } });
  }

  const r1 = await run("reg", ["add", REG_KEY, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"]);
  const r2 = await run("reg", ["add", REG_KEY, "/v", "ProxyServer", "/t", "REG_SZ", "/d", `${host}:${port}`, "/f"]);
  if (r1.code !== 0 || r2.code !== 0) {
    return { ok: false, detail: "写入注册表失败，请以管理员身份运行或手动设置", enabled: readSnapshot() !== null };
  }
  return { ok: true, detail: `已接管系统代理（${host}:${port}）`, enabled: true };
}

async function winDisable(): Promise<SystemProxyResult> {
  // 未接管过（无快照）时绝不能动用户的注册表代理设置
  if (!readSnapshot()) {
    return { ok: true, detail: "系统代理未被本应用接管，无需恢复", enabled: false };
  }
  const snap = readSnapshot();
  const prevRaw = snap?.entries["proxy"];
  if (prevRaw) {
    const old = JSON.parse(prevRaw) as { oldEnable: boolean; oldServer: string };
    if (old.oldEnable && old.oldServer) {
      await run("reg", ["add", REG_KEY, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"]);
      await run("reg", ["add", REG_KEY, "/v", "ProxyServer", "/t", "REG_SZ", "/d", old.oldServer, "/f"]);
    } else {
      await run("reg", ["add", REG_KEY, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"]);
    }
  } else {
    await run("reg", ["add", REG_KEY, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"]);
  }
  clearSnapshot();
  return { ok: true, detail: "已恢复系统代理原状", enabled: false };
}

// —— 对外入口 ——

export async function toggleSystemProxy(enable: boolean, host: string, port: number): Promise<SystemProxyResult> {
  try {
    if (process.platform === "darwin") {
      return enable ? await macEnable(host, port) : await macDisable();
    }
    if (process.platform === "win32") {
      return enable ? await winEnable(host, port) : await winDisable();
    }
    return { ok: false, detail: `当前平台（${process.platform}）暂不支持系统代理接管，请在系统设置中手动配置`, enabled: isSystemProxyTakenOver() };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      enabled: isSystemProxyTakenOver(),
    };
  }
}
