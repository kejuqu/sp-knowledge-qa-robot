import { describe, expect, it } from "vitest";
import { isTrustedMediaPermission } from "./permissions";

describe("isTrustedMediaPermission", () => {
  const allowed = ["http://localhost:3100", "https://qa.example.com"];

  it("允许可信域名使用麦克风 media 权限", () => {
    expect(isTrustedMediaPermission("http://localhost:3100/chat", "media", allowed)).toBe(true);
    expect(isTrustedMediaPermission("https://qa.example.com/chat", "media", allowed)).toBe(true);
  });

  it("拒绝非 media 权限、外部域名和内部协议页面", () => {
    expect(isTrustedMediaPermission("http://localhost:3100/chat", "geolocation", allowed)).toBe(
      false,
    );
    expect(isTrustedMediaPermission("https://evil.example.com", "media", allowed)).toBe(false);
    expect(isTrustedMediaPermission("kqa-internal://app/loading", "media", allowed)).toBe(false);
  });

  it("webContents 为空时回退校验 requestingOrigin", () => {
    expect(isTrustedMediaPermission("", "media", allowed, "http://localhost:3100")).toBe(true);
    expect(
      isTrustedMediaPermission("kqa-app://app/loading", "media", allowed, "http://localhost:3100"),
    ).toBe(true);
    expect(isTrustedMediaPermission("", "media", allowed, "https://evil.example.com")).toBe(false);
  });
});
