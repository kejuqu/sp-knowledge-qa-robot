import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: { access_token: "at-123", refresh_token: "rt-456" } as Record<string, string> | null,
}));
vi.mock("@kqa/auth/next", () => ({
  getSupabaseServerClient: async () => ({
    auth: {
      signInWithPassword: async () => ({
        data: {
          user: { id: "u1", email_confirmed_at: "2026-12-12T00:00:00Z" },
          session: state.session,
        },
        error: null,
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { status: "active" }, error: null }),
        }),
      }),
    }),
  }),
}));

import { POST } from "../../../apps/auth/src/app/api/signin/route";
import { buildDesktopAuthCallback } from "../../../apps/auth/src/lib/desktop-auth.ts";
import { parseDeepLink } from "../../../apps/desktop/src/main/deeplink.ts";

const req = (body: Record<string, unknown>) =>
  new Request("http://auth.lvh.me:3001/api/signin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /api/signin desktop handoff", () => {
  it("普通 Web 登录不返回会话令牌", async () => {
    const res = await POST(req({ email: "a@b.com", password: "pw" }));
    const json = await res.json();
    expect(json.session).toBeUndefined();
  });

  it("client=desktop 时返回访问与刷新令牌供桌面端建立会话", async () => {
    const res = await POST(req({ email: "a@b.com", password: "pw", client: "desktop" }));
    const json = await res.json();
    expect(json).toMatchObject({
      ok: true,
      membershipStatus: "active",
      session: { access_token: "at-123", refresh_token: "rt-456" },
    });
  });

  it("浏览器回调深链可被桌面端解析回会话令牌与目标路径", () => {
    const callbackUrl = buildDesktopAuthCallback(
      { access_token: "at-123", refresh_token: "rt-456" },
      "/documents",
    );
    expect(parseDeepLink(callbackUrl)).toEqual({
      kind: "auth-session",
      accessToken: "at-123",
      refreshToken: "rt-456",
      next: "/documents",
    });
  });
});
