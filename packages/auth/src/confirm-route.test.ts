import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("@kqa/auth/next", () => ({
  getSupabaseServerClient: async () => ({
    auth: { verifyOtp: mocks.verifyOtp },
    rpc: mocks.rpc,
  }),
}));
import { GET } from "../../../apps/auth/src/app/api/auth/confirm/route";
const request = (params: string) =>
  new Request(`http://auth.lvh.me:3001/api/auth/confirm?${params}`);
beforeEach(() => {
  vi.stubEnv("APP_ENV", "local");
  vi.clearAllMocks();
  mocks.verifyOtp.mockResolvedValue({
    data: { user: { email_confirmed_at: "2026-11-01", user_metadata: {} } },
    error: null,
  });
});
afterEach(() => vi.unstubAllEnvs());
it("recovery links verify and land on the set-password page", async () => {
  const response = await GET(request("token_hash=hash-1&type=recovery"));
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe("http://auth.lvh.me:3001/set-password");
  expect(mocks.verifyOtp).toHaveBeenCalledWith({ token_hash: "hash-1", type: "recovery" });
});
it("still accepts invite and magiclink types", async () => {
  for (const type of ["invite", "magiclink"]) {
    const response = await GET(request(`token_hash=h&type=${type}`));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://auth.lvh.me:3001/set-password");
  }
});
it("rejects unknown link types", async () => {
  const response = await GET(request("token_hash=h&type=recovery2"));
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toContain("/signup?error=invalid_link");
  expect(mocks.verifyOtp).not.toHaveBeenCalled();
});
