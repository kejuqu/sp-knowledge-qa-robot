import fs from "node:fs";
import path from "node:path";

/** 日志保留天数：超过该时间的旧日志文件会被自动清理，防止占用过多磁盘。 */
export const LOG_RETENTION_DAYS = 6;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_FILE_PATTERN = /^main-\d{4}-\d{2}-\d{2}(\.old)?\.log$/;

/** 本地时区的日期戳，用于按天分文件命名：2026-12-23 */
export function logDayStamp(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 删除日志目录中超过保留期的旧日志文件（按文件修改时间判断）。
 * 只清理匹配 main-YYYY-MM-DD.log / main-YYYY-MM-DD.old.log 的文件，不影响其他文件。
 * 返回删除的文件数量；任何错误都不会抛出。
 */
export function pruneOldLogFiles(
  dir: string,
  retentionDays: number = LOG_RETENTION_DAYS,
  now: Date = new Date(),
): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0; // 目录不存在或不可读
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
      // 单个文件清理失败（如权限问题）不影响其余文件
    }
  }
  return deleted;
}
