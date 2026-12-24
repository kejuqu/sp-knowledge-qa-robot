import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  smtp: false,
  sendMail: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}));
vi.mock("@kqa/auth/next", () => ({
  getSupabaseServerClient: async () => ({
    auth: { resetPasswordForEmail: mocks.resetPasswordForEmail },
  }),
}));
vi.mock("@kqa/auth/mail", () => ({
  hasLocalSmtp: () => mocks.smtp,
  sendLocalAuthEmail: mocks.sendMail,
  MailError: class extends Error {
    status = 502;
  },
}));
import { POST } from "../../../apps/auth/src/app/api/password/forgot/route";
const request = (email: unknown) =>
  new Request("http://auth.lvh.me:3001/api/password/forgot", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
beforeEach(() => {
  vi.stubEnv("APP_ENV", "local");
  mocks.smtp = false;
  vi.clearAllMocks();
  mocks.resetPasswordForEmail.mockResolvedValue({ error: null });
  mocks.sendMail.mockResolvedValue({ id: "user-id" });
});
afterEach(() => vi.unstubAllEnvs());
it("local mode asks Supabase to send the recovery email into the test inbox", async () => {
  const response = await POST(request("User@Example.com"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, emailDelivery: "local" });
  expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith("user@example.com");
  expect(mocks.sendMail).not.toHaveBeenCalled();
});
it("sends through the configured SMTP instead when SMTP_HOST is set", async () => {
  mocks.smtp = true;
  const response = await POST(request("user@example.com"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, emailDelivery: "smtp" });
  expect(mocks.sendMail).toHaveBeenCalledWith({
    type: "recovery",
    email: "user@example.com",
    ignoreUnknownUser: true,
  });
  expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled();
});
it("does not reveal whether an SMTP-mode email address is registered", async () => {
  mocks.smtp = true;
  // Unknown addresses silently skip delivery but must look identical to a sent mail.
  mocks.sendMail.mockResolvedValue(null);
  const response = await POST(request("ghost@example.com"));
  expect(response.status).toBe(200);
  expect((await response.json()).ok).toBe(true);
});
it("surfaces rate limiting from either delivery path", async () => {
  mocks.resetPasswordForEmail.mockResolvedValue({
    error: { status: 429, message: "email rate limit exceeded" },
  });
  const response = await POST(request("user@example.com"));
  expect(response.status).toBe(429);
  expect((await response.json()).ok).toBeUndefined();
});
it("rejects malformed emails and leaves production untouched", async () => {
  expect((await POST(request("not-an-email"))).status).toBe(400);
  vi.stubEnv("APP_ENV", "production");
  expect((await POST(request("user@example.com"))).status).toBe(501);
  expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled();
  expect(mocks.sendMail).not.toHaveBeenCalled();
});
