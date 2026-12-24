import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SERVER_LOG_RETENTION_DAYS,
  formatServerLogLine,
  pruneOldServerLogFiles,
  resolveServerLogFilePath,
  serverLogDayStamp,
} from "./logger";

test("serverLogDayStamp formats a local date stamp", () => {
  assert.equal(serverLogDayStamp(new Date(2026, 11, 23, 9, 5, 3)), "2026-12-23");
  assert.equal(serverLogDayStamp(new Date(2026, 0, 2)), "2026-01-02");
});

test("resolveServerLogFilePath names the file by day", () => {
  const filePath = resolveServerLogFilePath("/tmp/logs", new Date(2026, 11, 23));
  assert.equal(filePath, path.join("/tmp/logs", "server-2026-12-23.log"));
});

test("formatServerLogLine includes timestamp and level", () => {
  const line = formatServerLogLine("error", ["boom", { a: 1 }]);
  assert.match(line, /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\] \[error\] boom \{"a":1\}$/);
  const errLine = formatServerLogLine("error", [new Error("nope")]);
  assert.ok(errLine.includes("Error: nope"));
});

test("pruneOldServerLogFiles deletes only expired server log files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-server-log-test-"));
  try {
    const now = new Date(2026, 11, 23, 12, 0, 0);
    const old = new Date(now.getTime() - (SERVER_LOG_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000);
    const touch = (name: string, mtime: Date) => {
      const filePath = path.join(dir, name);
      fs.writeFileSync(filePath, "x");
      fs.utimesSync(filePath, mtime, mtime);
    };
    touch("server-2026-12-16.log", old);
    touch("server-2026-12-16.1.log", old);
    touch("other.log", old);
    touch("server-2026-12-22.log", now);
    assert.equal(pruneOldServerLogFiles(dir, SERVER_LOG_RETENTION_DAYS, now), 2);
    assert.ok(!fs.existsSync(path.join(dir, "server-2026-12-16.log")));
    assert.ok(fs.existsSync(path.join(dir, "other.log")));
    assert.ok(fs.existsSync(path.join(dir, "server-2026-12-22.log")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pruneOldServerLogFiles returns 0 for a missing directory", () => {
  assert.equal(pruneOldServerLogFiles(path.join(os.tmpdir(), "kqa-missing-dir")), 0);
});
