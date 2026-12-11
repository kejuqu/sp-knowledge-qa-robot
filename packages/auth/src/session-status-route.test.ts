import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeNextPath } from "../../../apps/auth/src/lib/safe-next.ts";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email_confirmed_at: string | null },
}));
vi.mock("@kqa/auth/next", () => ({
  getSupabaseServerClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: null }),
    },
  }),
}));

import { GET } from "../../../apps/auth/src/app/api/auth/session/route";
import * as webSessionRoute from "../../../apps/web/src/app/api/auth/session/route";

beforeEach(() => {
  state.user = null;
});

describe("GET /api/auth/session", () => {
  it("apps/web 重新导出 GET 处理器供桌面端探测登录态", async () => {
    state.user = { id: "u1", email_confirmed_at: "2026-12-11T00:00:00Z" };
    expect(webSessionRoute.GET).toBeDefined();
    const response = await webSessionRoute.GET!();
    expect(await response.json()).toEqual({ authenticated: true });
  });
  it("匿名用户返回 authenticated: false", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ authenticated: false });
  });

  it("邮箱未验证用户返回 authenticated: false", async () => {
    state.user = { id: "u1", email_confirmed_at: null };
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: false });
  });

  it("已验证用户返回 authenticated: true", async () => {
    state.user = { id: "u1", email_confirmed_at: "2026-12-11T00:00:00Z" };
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: true });
  });
});

describe("safeNextPath", () => {
  it.each(["/documents", "/chat/conv-123", "/settings?tab=profile"])("允许相对路径 %s", (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    null,
    "",
    "documents",
    "https://evil.com/chat",
    "//evil.com/chat",
    "/\\evil.com",
    "/chat\nLocation: https://evil.com",
  ])("拒绝不安全路径 %s", (value) => {
    expect(safeNextPath(value)).toBeNull();
  });
});
