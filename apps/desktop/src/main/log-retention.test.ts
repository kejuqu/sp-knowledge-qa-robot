import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOG_RETENTION_DAYS, logDayStamp, pruneOldLogFiles } from "./log-retention";

describe("logDayStamp", () => {
  it("formats a local date stamp", () => {
    expect(logDayStamp(new Date(2026, 11, 23, 9, 5, 3))).toBe("2026-12-23");
    expect(logDayStamp(new Date(2026, 0, 2))).toBe("2026-01-02");
  });
});

describe("pruneOldLogFiles", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-log-retention-test-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function touch(fileName: string, mtime: Date): void {
    const filePath = path.join(dir, fileName);
    fs.writeFileSync(filePath, "x");
    fs.utimesSync(filePath, mtime, mtime);
  }

  it("deletes dated log files older than the retention period", () => {
    const now = new Date(2026, 11, 23, 12, 0, 0);
    const old = new Date(now.getTime() - (LOG_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000);
    const recent = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    touch("main-2026-12-16.log", old);
    touch("main-2026-12-16.old.log", old);
    touch("main-2026-12-22.log", recent);
    expect(pruneOldLogFiles(dir, LOG_RETENTION_DAYS, now)).toBe(2);
    expect(fs.existsSync(path.join(dir, "main-2026-12-16.log"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "main-2026-12-16.old.log"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "main-2026-12-22.log"))).toBe(true);
  });

  it("keeps files exactly at the retention boundary", () => {
    const now = new Date(2026, 11, 23, 12, 0, 0);
    const boundary = new Date(now.getTime() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    touch("main-2026-12-17.log", boundary);
    expect(pruneOldLogFiles(dir, LOG_RETENTION_DAYS, now)).toBe(0);
  });

  it("ignores files that do not match the log naming pattern", () => {
    const now = new Date(2026, 11, 23, 12, 0, 0);
    const old = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    touch("other.log", old);
    touch("main.log", old);
    touch("settings.json", old);
    expect(pruneOldLogFiles(dir, LOG_RETENTION_DAYS, now)).toBe(0);
    expect(fs.existsSync(path.join(dir, "other.log"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "main.log"))).toBe(true);
  });

  it("returns 0 when the directory does not exist", () => {
    expect(pruneOldLogFiles(path.join(dir, "missing"))).toBe(0);
  });
});
