import { describe, expect, it } from "vitest";
import { resolveSessionProxy } from "./proxy";

describe("resolveSessionProxy", () => {
  it("线上模式保持系统代理设置", () => {
    expect(resolveSessionProxy("online")).toEqual({ mode: "system" });
  });

  it("本地模式通过 PAC 脚本让 lvh.me 与 loopback 直连，其余请求沿用系统代理", () => {
    const config = resolveSessionProxy("local");
    expect(config.mode).toBe("pac_script");
    if (config.mode !== "pac_script") throw new Error("expected pac_script");
    const script = decodeURIComponent(config.pacScript.replace(/^data:text\/javascript,/, ""));
    expect(script).toContain('shExpMatch(host, "*.lvh.me")');
    expect(script).toContain('host === "localhost"');
    expect(script).toContain('host === "127.0.0.1"');
    expect(script).toContain('return "DIRECT"');
    expect(script).toContain('return "SYSTEM"');
  });
});
