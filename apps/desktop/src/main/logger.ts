import path from "node:path";
import log from "electron-log/main";
import { LOG_RETENTION_DAYS, logDayStamp, pruneOldLogFiles } from "./log-retention";

log.initialize();

// 按天分文件写入（main-YYYY-MM-DD.log），便于排查问题和控制保留量；
// 单文件超过 maxSize 时 electron-log 会自动轮转为 .old.log。
log.transports.file.resolvePathFn = (vars) =>
  path.join(vars.libraryDefaultDir, `main-${logDayStamp()}.log`);
log.transports.file.maxSize = 5 * 1024 * 1024;

export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * 初始化全局日志器（应用启动时调用一次）：
 * 清理超过保留期的旧日志文件，返回 electron-log 实例。
 */
export function initLogger(): typeof log {
  const filePath = getLogFilePath();
  if (filePath) {
    try {
      const deleted = pruneOldLogFiles(path.dirname(filePath), LOG_RETENTION_DAYS);
      if (deleted > 0) {
        log.info(`[desktop] pruned ${deleted} log file(s) older than ${LOG_RETENTION_DAYS} days`);
      }
    } catch {
      // 清理失败不影响启动
    }
  }
  return log;
}

/** 获取全局日志器。 */
export function getLogger(): typeof log {
  return log;
}

/** 当前日志文件的完整路径；不可用时返回 null。 */
export function getLogFilePath(): string | null {
  try {
    return log.transports.file.getFile().path;
  } catch {
    return null;
  }
}
