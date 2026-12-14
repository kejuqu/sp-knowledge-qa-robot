import { describe, expect, it } from "vitest";
import { resolveDictationSettingsUrl } from "./os-settings";

describe("resolveDictationSettingsUrl", () => {
  it("macOS 打开键盘设置（含听写），Windows 打开语音设置", () => {
    expect(resolveDictationSettingsUrl("darwin")).toBe(
      "x-apple.systempreferences:com.apple.Keyboard-Settings.extension",
    );
    expect(resolveDictationSettingsUrl("win32")).toBe("ms-settings:speech");
  });

  it("不支持的平台返回 null", () => {
    expect(resolveDictationSettingsUrl("linux")).toBeNull();
  });
});
