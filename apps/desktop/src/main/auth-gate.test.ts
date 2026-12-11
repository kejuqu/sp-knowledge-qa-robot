import { describe, expect, it, vi } from "vitest";
import { resolveInitialRoute } from "./auth-gate";
import { checkSession } from "./session";

describe("resolveInitialRoute", () => {
  it("未登录访问功能区时跳转登录页并携带 next", () => {
    expect(resolveInitialRoute({ targetPath: "/documents", authenticated: false })).toEqual({
      urlPath: "/signin?next=%2Fdocuments",
    });
  });

  it("已登录直接进入目标功能区", () => {
    expect(resolveInitialRoute({ targetPath: "/documents", authenticated: true })).toEqual({
      urlPath: "/documents",
    });
  });

  it("未登录访问认证公开页时不重复拼接 next，避免死循环", () => {
    expect(resolveInitialRoute({ targetPath: "/signin", authenticated: false })).toEqual({
      urlPath: "/signin",
    });
    expect(resolveInitialRoute({ targetPath: "/signup", authenticated: false })).toEqual({
      urlPath: "/signup",
    });
    expect(
      resolveInitialRoute({ targetPath: "/auth/confirm?token_hash=abc", authenticated: false }),
    ).toEqual({
      urlPath: "/auth/confirm?token_hash=abc",
    });
  });

  it("已登录访问 / 根路径时进入 /chat", () => {
    expect(resolveInitialRoute({ targetPath: "/", authenticated: true })).toEqual({
      urlPath: "/chat",
    });
  });
});

describe("checkSession", () => {
  it("会话接口返回 authenticated: true 时为已登录", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ authenticated: true }));
    expect(await checkSession(fetchImpl, "http://app.lvh.me:3100")).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://app.lvh.me:3100/api/auth/session",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("HTTP 错误或网络异常时按未登录处理", async () => {
    expect(
      await checkSession(
        async () => Response.json({ error: "down" }, { status: 500 }),
        "http://app.lvh.me:3100",
      ),
    ).toBe(false);
    expect(
      await checkSession(
        async () => Promise.reject(new Error("offline")),
        "http://app.lvh.me:3100",
      ),
    ).toBe(false);
  });
});
