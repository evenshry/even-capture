// ============================================================
// 会话 JSONL 持久化 —— 按天一个文件，追加写；读取支持尾部截取
// 目录：userData/sessions/YYYY-MM-DD.jsonl
// ============================================================
import * as fs from "fs";
import * as path from "path";
import { MAX_SESSIONS, type CaptureSession, type HistoryDay } from "../shared/capture";

/** 单日文件超过该大小时只读尾部（避免超大历史卡死主进程） */
const MAX_READ_BYTES = 256 * 1024 * 1024;

export class SessionStore {
  private dir = "";
  private stream: fs.WriteStream | null = null;
  private streamDay = "";

  setDir(dir: string): void {
    if (dir === this.dir) return;
    this.closeStream();
    this.dir = dir;
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }

  /** 追加一条会话到当天的 jsonl */
  append(session: CaptureSession): void {
    if (!this.dir) return;
    const day = dayOf(session.startedAt);
    if (day !== this.streamDay) {
      this.closeStream();
      this.streamDay = day;
      this.stream = fs.createWriteStream(path.join(this.dir, `${day}.jsonl`), { flags: "a" });
      this.stream.on("error", () => {
        /* 磁盘异常不影响抓包主流程 */
      });
    }
    this.stream!.write(JSON.stringify(session) + "\n");
  }

  closeStream(): void {
    try {
      this.stream?.end();
    } catch {
      /* ignore */
    }
    this.stream = null;
    this.streamDay = "";
  }

  /** 列出有历史记录的日期（新在前） */
  listDays(): HistoryDay[] {
    if (!this.dir || !fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .map((f) => ({
        day: f.replace(/\.jsonl$/, ""),
        sizeBytes: fs.statSync(path.join(this.dir, f)).size,
      }))
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  /** 读取最近一次会话（重启恢复：取最新一天的尾部） */
  loadRecent(): CaptureSession[] {
    const days = this.listDays();
    if (days.length === 0) return [];
    return this.loadFile(path.join(this.dir, `${days[0].day}.jsonl`));
  }

  /** 读取指定日期的全部会话（超限取尾部） */
  loadDay(day: string): CaptureSession[] {
    if (!this.dir) return [];
    const file = path.join(this.dir, `${sanitizeDay(day)}.jsonl`);
    if (!fs.existsSync(file)) return [];
    return this.loadFile(file);
  }

  private loadFile(file: string): CaptureSession[] {
    let raw: string;
    try {
      raw = readTail(file, MAX_READ_BYTES);
    } catch {
      return [];
    }
    const sessions: CaptureSession[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const s = JSON.parse(trimmed) as CaptureSession;
        if (s && typeof s.id === "string") sessions.push(s);
      } catch {
        /* 跳过损坏行 */
      }
    }
    if (sessions.length > MAX_SESSIONS) {
      sessions.splice(0, sessions.length - MAX_SESSIONS);
    }
    return sessions;
  }
}

function dayOf(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function sanitizeDay(day: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : day.replace(/[^0-9-]/g, "");
}

/** 读取文件尾部；超过 maxBytes 时从近似行边界处截取 */
function readTail(file: string, maxBytes: number): string {
  const stat = fs.statSync(file);
  if (stat.size <= maxBytes) return fs.readFileSync(file, "utf-8");
  const fd = fs.openSync(file, "r");
  try {
    const start = stat.size - maxBytes;
    const buf = Buffer.alloc(maxBytes);
    fs.readSync(fd, buf, 0, maxBytes, start);
    let text = buf.toString("utf-8");
    // 丢弃截断的首行
    const firstNewline = text.indexOf("\n");
    if (firstNewline > -1) text = text.slice(firstNewline + 1);
    return text;
  } finally {
    fs.closeSync(fd);
  }
}
