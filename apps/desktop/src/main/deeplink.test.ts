import { describe, expect, it } from "vitest";
import { resolveDesktopConfig } from "./config";
import { parseDeepLink } from "./deeplink";
import { isAllowedAppUrl } from "./navigation";

describe("resolveDesktopConfig", () => {
  it("线上模式缺少 WEB_APP_URL 时抛出明确错误", () => {
    expect(() => resolveDesktopConfig({ DESKTOP_MODE: "online" })).toThrow(/WEB_APP_URL/);
  });

  it("线上模式读取 WEB_APP_URL，未单独配置 AUTH_APP_URL 时复用同源地址", () => {
    expect(
      resolveDesktopConfig({ DESKTOP_MODE: "online", WEB_APP_URL: "https://qa.example.com/" }),
    ).toEqual({
      webAppUrl: "https://qa.example.com",
      authAppUrl: "https://qa.example.com",
    });
  });

  it("线上模式支持独立 AUTH_APP_URL", () => {
    expect(
      resolveDesktopConfig({
        DESKTOP_MODE: "online",
        WEB_APP_URL: "https://qa.example.com",
        AUTH_APP_URL: "https://auth.example.com",
      }),
    ).toEqual({
      webAppUrl: "https://qa.example.com",
      authAppUrl: "https://auth.example.com",
    });
  });

  it("本地模式默认加载本地 Web 与认证中心", () => {
    expect(resolveDesktopConfig({})).toEqual({
      webAppUrl: "http://app.lvh.me:3100",
      authAppUrl: "http://auth.lvh.me:3001",
    });
  });

  it("打包后的安装包默认连接线上生产地址", () => {
    expect(resolveDesktopConfig({}, true)).toEqual({
      webAppUrl: "https://sp-knowledge-qa-robot.vercel.app",
      authAppUrl: "https://sp-knowledge-qa-robot.vercel.app",
    });
  });

  it("打包后的安装包仍支持环境变量覆盖地址", () => {
    expect(resolveDesktopConfig({ WEB_APP_URL: "https://qa.example.com/" }, true)).toEqual({
      webAppUrl: "https://qa.example.com",
      authAppUrl: "https://qa.example.com",
    });
  });
});

describe("parseDeepLink", () => {
  it("解析 kqa://chat 与 kqa:///documents", () => {
    expect(parseDeepLink("kqa://chat")).toEqual({ kind: "route", path: "/chat" });
    expect(parseDeepLink("kqa:///documents")).toEqual({ kind: "route", path: "/documents" });
  });

  it("解析 kqa://open?path=... 并保留查询参数", () => {
    expect(parseDeepLink("kqa://open?path=/chat?id=abc")).toEqual({
      kind: "route",
      path: "/chat?id=abc",
    });
  });

  it("解析认证回调 code", () => {
    expect(parseDeepLink("kqa://auth/callback?code=pkce-123")).toEqual({
      kind: "auth-callback",
      code: "pkce-123",
    });
  });

  it("解析浏览器登录回传的 access_token / refresh_token 与目标路径", () => {
    const hash = new URLSearchParams({
      access_token: "tok-abc",
      refresh_token: "ref-def",
      next: "/documents",
    }).toString();
    expect(parseDeepLink(`kqa://auth/callback#${hash}`)).toEqual({
      kind: "auth-session",
      accessToken: "tok-abc",
      refreshToken: "ref-def",
      next: "/documents",
    });
  });

  it("浏览器登录回传的 next 不安全时回退到 /chat", () => {
    const hash = new URLSearchParams({
      access_token: "tok-abc",
      refresh_token: "ref-def",
      next: "https://evil.com",
    }).toString();
    expect(parseDeepLink(`kqa://auth/callback#${hash}`)).toEqual({
      kind: "auth-session",
      accessToken: "tok-abc",
      refreshToken: "ref-def",
      next: "/chat",
    });
  });

  it.each([
    "kqa://open?path=https://evil.com",
    "kqa://open?path=//evil.com",
    "kqa://open?path=/\\evil.com",
    "kqa://unknown-host/chat",
    "kqa://auth/callback",
    "kqa://auth/callback#access_token=only-one",
    "https://evil.com/chat",
    "not a url",
  ])("拒绝不安全或无法识别的 Deep Link: %s", (raw) => {
    expect(parseDeepLink(raw)).toBeNull();
  });
});

describe("isAllowedAppUrl", () => {
  const allowed = ["http://app.lvh.me:3100", "http://auth.lvh.me:3001"];

  it("放行受信任来源的应用内路径", () => {
    expect(isAllowedAppUrl("http://app.lvh.me:3100/chat", allowed)).toBe(true);
    expect(isAllowedAppUrl("http://auth.lvh.me:3001/signin", allowed)).toBe(true);
  });

  it.each([
    "http://app.lvh.me:3100.evil.com/chat",
    "https://evil.com",
    "http://app.lvh.me:9999/chat",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ])("拦截非受信任来源: %s", (url) => {
    expect(isAllowedAppUrl(url, allowed)).toBe(false);
  });
});
