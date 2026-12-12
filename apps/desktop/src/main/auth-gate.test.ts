import { describe, expect, it, vi } from "vitest";
import { createNavigationGuard, createSingleFlight, resolveInitialRoute } from "./auth-gate";
import { resolveDesktopMode } from "./config";
import { extractDeepLinkFromArgv } from "./deeplink";
import { checkSession, establishSession } from "./session";

describe("createSingleFlight", () => {
  it("并发触发启动时复用同一个进行中的 Promise，结束后可再次执行", async () => {
    const resolvers: Array<() => void> = [];
    const fn = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const run = createSingleFlight(fn);

    const first = run();
    const second = run();
    expect(first).toBe(second);
    expect(fn).toHaveBeenCalledTimes(1);

    resolvers[0]();
    await first;
    const third = run();
    expect(fn).toHaveBeenCalledTimes(2);
    resolvers[1]();
    await third;
  });
});

describe("startup and navigation integration guards", () => {
  it("支持通过 --online 参数进入线上模式（跨平台脚本兼容）", () => {
    expect(resolveDesktopMode({}, ["electron", ".", "--online"])).toBe("online");
    expect(resolveDesktopMode({ DESKTOP_MODE: "online" }, ["electron", "."])).toBe("online");
    expect(resolveDesktopMode({}, ["electron", "."])).toBeUndefined();
  });

  it("从冷启动 argv 中提取 kqa:// Deep Link", () => {
    expect(extractDeepLinkFromArgv(["Electron.exe", "app.asar", "kqa://documents"])).toBe(
      "kqa://documents",
    );
    expect(extractDeepLinkFromArgv(["Electron", "."])).toBeUndefined();
  });

  it("并发导航时仅允许最新一次请求落地，丢弃过期的会话探测结果", () => {
    const guard = createNavigationGuard();
    const first = guard.begin();
    const second = guard.begin();
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);
  });
});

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
    expect(
      resolveInitialRoute({
        targetPath: "/auth/confirm#access_token=abc&refresh_token=def",
        authenticated: false,
      }),
    ).toEqual({
      urlPath: "/auth/confirm#access_token=abc&refresh_token=def",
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

describe("establishSession", () => {
  it("将浏览器回传的令牌提交给 /api/auth/session 写入桌面端 Cookie", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ok: true }));
    const ok = await establishSession(fetchImpl, "http://app.lvh.me:3100", {
      accessToken: "tok-1",
      refreshToken: "ref-1",
    });
    expect(ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://app.lvh.me:3100/api/auth/session",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ access_token: "tok-1", refresh_token: "ref-1" }),
      }),
    );
  });

  it("会话写入失败时返回 false", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ error: "expired" }, { status: 400 }));
    expect(
      await establishSession(fetchImpl, "http://app.lvh.me:3100", {
        accessToken: "bad",
        refreshToken: "bad",
      }),
    ).toBe(false);
  });
});
