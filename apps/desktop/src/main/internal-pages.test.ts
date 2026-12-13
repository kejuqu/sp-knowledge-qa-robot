import { describe, expect, it } from "vitest";
import {
  buildBrowserLoginUrl,
  internalPageUrl,
  isInternalPageUrl,
  renderInternalPage,
  renderLoginHtml,
} from "./internal-pages";
import { isExternalBrowserUrl, resolveWindowOpenAction } from "./navigation";

describe("renderLoginHtml", () => {
  it("生成通过 preload 桥接发起浏览器登录的按钮与状态区", () => {
    const html = renderLoginHtml("http://auth.lvh.me:3001", "/documents?tab=shared");
    expect(html).toContain("openBrowserLogin");
    expect(html).toContain('id="login-status"');
    expect(html).toContain('id="copy-login-link"');
    expect(html).toContain('id="copy-tooltip"');
    expect(html).toContain("已复制成功");
    expect(html).toContain("navigator.clipboard.writeText");
    expect(html).toContain(
      "http://auth.lvh.me:3001/signin?client=desktop&next=%2Fdocuments%3Ftab%3Dshared",
    );
    expect(html).not.toContain('target="_blank"');
    expect(html).toContain("background:oklch(0.49 0.13 158 / 0.86)");
    expect(html).not.toContain("#0f172a");
  });

  it("为内联脚本生成随机 nonce 并写入 CSP", () => {
    const first = renderLoginHtml("http://auth.lvh.me:3001", "/chat");
    const second = renderLoginHtml("http://auth.lvh.me:3001", "/chat");
    const nonceMatch = first.match(/script-src 'nonce-([^']+)'/);
    expect(nonceMatch?.[1]).toBeTruthy();
    expect(first).toContain(`<script nonce="${nonceMatch?.[1]}">`);
    expect(first).not.toBe(second);
  });

  it("非法 next 路径回退为 /chat", () => {
    const html = renderLoginHtml("http://auth.lvh.me:3001", "https://evil.example.com");
    expect(html).toContain('openBrowserLogin("/chat")');
    expect(html).not.toContain("evil.example.com");
  });

  it("生成的登录链接可被系统浏览器拦截器识别", () => {
    const url = buildBrowserLoginUrl("http://auth.lvh.me:3001", "/chat");
    expect(isExternalBrowserUrl(url)).toBe(true);
  });

  it("带 client=desktop 的认证中心弹窗请求交给系统浏览器，其余站内弹窗在应用内路由", () => {
    const origins = ["http://app.lvh.me:3100", "http://auth.lvh.me:3001"];
    const desktopLogin = buildBrowserLoginUrl("http://auth.lvh.me:3001", "/chat");
    expect(resolveWindowOpenAction(desktopLogin, origins)).toEqual({ action: "external" });
    expect(resolveWindowOpenAction("http://app.lvh.me:3100/documents?id=1", origins)).toEqual({
      action: "route",
      path: "/documents?id=1",
    });
  });
});

describe("kqa-app:// internal pages", () => {
  it("生成标准协议 URL 供登录、加载与错误页使用", async () => {
    const loginUrl = internalPageUrl("login", { next: "/documents?id=1" });
    expect(loginUrl).toBe("kqa-app://login?next=%2Fdocuments%3Fid%3D1");
    expect(isInternalPageUrl(loginUrl)).toBe(true);
    expect(isInternalPageUrl("data:text/html,hello")).toBe(false);

    const res = renderInternalPage(loginUrl, "http://auth.lvh.me:3001");
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('openBrowserLogin("/documents?id=1")');
  });

  it("未知内置页返回 404", () => {
    const res = renderInternalPage("kqa-app://unknown", "http://auth.lvh.me:3001");
    expect(res.status).toBe(404);
  });
});
