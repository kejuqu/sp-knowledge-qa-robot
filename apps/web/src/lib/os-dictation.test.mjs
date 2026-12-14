import assert from "node:assert/strict";
import { test } from "node:test";
import { detectOsPlatform, shouldShowDictationGuide } from "./os-dictation.ts";

test("根据桌面平台标识和 UserAgent 识别 macOS 与 Windows", () => {
  assert.equal(
    detectOsPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "darwin"),
    "mac",
  );
  assert.equal(detectOsPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "win32"), "windows");
  assert.equal(detectOsPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
  assert.equal(detectOsPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "mac");
  assert.equal(detectOsPlatform("Mozilla/5.0 (X11; Linux x86_64)"), "other");
});

test("权限拒绝和在线语音服务不可用时弹出系统离线听写引导", () => {
  for (const code of ["not-allowed", "service-not-allowed", "audio-capture", "network"]) {
    assert.equal(shouldShowDictationGuide(code), true, code);
  }
  for (const code of ["no-speech", "correction-failed", "start-failed"]) {
    assert.equal(shouldShowDictationGuide(code), false, code);
  }
});
