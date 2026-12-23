import fs from "node:fs";
import path from "node:path";

/**
 * 服务端文件日志（零依赖）：
 * - 按天分文件写入（logs/server-YYYY-MM-DD.log），只记录服务端错误等关键事件
 * - 启动/跨天时自动清理超过保留期的旧文件，防止占用过多磁盘
 * - 写入失败永不抛出——日志不能成为故障来源
 */

export const SERVER_LOG_RETENTION_DAYS = 6;

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ROTATED_FILES = 2;
const MAX_TEXT_CHARS = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_FILE_PATTERN = /^server-\d{4}-\d{2}-\d{2}(\.\d+)?\.log$/;

export type ServerLogLevel = "info" | "warn" | "error";

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/** 本地时区的日期戳：2026-12-23 */
export function serverLogDayStamp(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function resolveServerLogDir(): string {
  return process.env.KQA_LOG_DIR ?? path.join(process.cwd(), "logs");
}

export function resolveServerLogFilePath(
  dir: string = resolveServerLogDir(),
  date: Date = new Date(),
): string {
  return path.join(dir, `server-${serverLogDayStamp(date)}.log`);
}

export function formatServerLogLine(level: ServerLogLevel, args: unknown[]): string {
  const now = new Date();
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
  const text = args
    .map((value) => {
      if (value instanceof Error) return value.stack ?? value.message;
      if (typeof value === "string") return value;
      try {
        const json = JSON.stringify(value);
        if (json === undefined) return String(value);
        return json.length > MAX_TEXT_CHARS
          ? `${json.slice(0, MAX_TEXT_CHARS)}…(truncated)`
          : json;
      } catch {
        return String(value);
      }
    })
    .join(" ");
  const line = `[${stamp}] [${level}] ${text}`;
  return line.length > MAX_TEXT_CHARS ? `${line.slice(0, MAX_TEXT_CHARS)}…(truncated)` : line;
}

/** 删除超过保留期的旧日志文件（按修改时间），返回删除数量，永不抛出。 */
export function pruneOldServerLogFiles(
  dir: string,
  retentionDays: number = SERVER_LOG_RETENTION_DAYS,
  now: Date = new Date(),
): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  let deleted = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !LOG_FILE_PATTERN.test(entry.name)) continue;
    const filePath = path.join(dir, entry.name);
    try {
      if (fs.statSync(filePath).mtimeMs < cutoff) {
        fs.rmSync(filePath);
        deleted += 1;
      }
    } catch {
      // 单个文件清理失败不影响其余文件
    }
  }
  return deleted;
}

/** 单文件超限后轮转为 server-YYYY-MM-DD.1.log / .2.log。 */
function rotateIfNeeded(filePath: string): void {
  let size = 0;
  try {
    size = fs.statSync(filePath).size;
  } catch {
    return; // 文件还不存在
  }
  if (size < MAX_FILE_BYTES) return;
  try {
    const base = filePath.replace(/\.log$/, "");
    const oldest = `${base}.${MAX_ROTATED_FILES}.log`;
    if (fs.existsSync(oldest)) fs.rmSync(oldest);
    for (let i = MAX_ROTATED_FILES - 1; i >= 1; i -= 1) {
      const from = `${base}.${i}.log`;
      if (fs.existsSync(from)) fs.renameSync(from, `${base}.${i + 1}.log`);
    }
    fs.renameSync(filePath, `${base}.1.log`);
  } catch {
    // 轮转失败时继续写入原文件
  }
}

let lastPruneDay = "";

function write(level: ServerLogLevel, args: unknown[]): void {
  try {
    const dir = resolveServerLogDir();
    fs.mkdirSync(dir, { recursive: true });
    // 每个自然日最多清理一次，避免每次写日志都扫描目录
    const today = serverLogDayStamp();
    if (lastPruneDay !== today) {
      lastPruneDay = today;
      pruneOldServerLogFiles(dir);
    }
    const filePath = resolveServerLogFilePath(dir);
    rotateIfNeeded(filePath);
    fs.appendFileSync(filePath, `${formatServerLogLine(level, args)}\n`);
  } catch {
    // 日志写入失败不影响请求处理
  }
}

/** 服务端日志：错误落盘到 logs/server-YYYY-MM-DD.log，同时在终端输出便于开发调试。 */
export const serverLogger = {
  info(...args: unknown[]): void {
    console.info("[server]", ...args);
    write("info", args);
  },
  warn(...args: unknown[]): void {
    console.warn("[server]", ...args);
    write("warn", args);
  },
  error(...args: unknown[]): void {
    console.error("[server]", ...args);
    write("error", args);
  },
};
