import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { getSupabaseAdmin, result } from "@kqa/db";

export class MailError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}
export function hasLocalSmtp() {
  return !!process.env.SMTP_HOST;
}

/** Local SMTP transport from environment variables; shared by auth emails and chat summary emails. */
export function createLocalSmtpTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_FROM)
    throw new MailError("请配置 SMTP_HOST 和 SMTP_FROM", 503);
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    ...(process.env.SMTP_USER
      ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } }
      : {}),
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  });
}
/** Local SMTP configuration only; no project-wide SMTP settings are changed. */
export function sendLocalAuthEmail(input: {
  type: "recovery";
  email: string;
  ignoreUnknownUser: true;
}): Promise<{ id: string } | null>;
export function sendLocalAuthEmail(input: {
  type: "signup" | "invite" | "magiclink" | "recovery";
  email: string;
  password?: string;
  data?: Record<string, string>;
  ignoreUnknownUser?: boolean;
}): Promise<{ id: string }>;
export async function sendLocalAuthEmail(input: {
  type: "signup" | "invite" | "magiclink" | "recovery";
  email: string;
  password?: string;
  data?: Record<string, string>;
  /** Recovery only: return null instead of throwing when the address is not registered,
   *  so callers can respond with a generic success and avoid leaking account existence. */
  ignoreUnknownUser?: boolean;
}): Promise<{ id: string } | null> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_FROM)
    throw new MailError("请配置 SMTP_HOST 和 SMTP_FROM", 503);
  const admin = getSupabaseAdmin();
  const reserved = await result(
    admin.rpc("reserve_auth_email", {
      email_hash: createHash("sha256").update(input.email.toLowerCase()).digest("hex"),
    }),
  );
  if (!reserved) throw new MailError("发送过于频繁，请稍后重试", 429);
  const generated = await admin.auth.admin.generateLink(
    input.type === "signup"
      ? {
          type: "signup",
          email: input.email,
          password: input.password!,
          options: { data: input.data },
        }
      : { type: input.type, email: input.email },
  );
  if (generated.error) {
    if (input.type === "recovery" && input.ignoreUnknownUser) {
      const code = (generated.error as { error_code?: string }).error_code;
      if (code === "user_not_found") return null;
    }
    throw new MailError("无法生成邮箱验证邮件，请稍后重试");
  }
  const url = new URL("/api/auth/confirm", process.env.AUTH_APP_URL ?? "http://auth.lvh.me:3001");
  url.searchParams.set("token_hash", generated.data.properties.hashed_token);
  url.searchParams.set("type", input.type);
  const transport = createLocalSmtpTransport();
  const subject =
    input.type === "invite"
      ? "团队知识库邀请"
      : input.type === "recovery"
        ? "重置你的密码"
        : "验证你的邮箱";
  const greeting =
    input.type === "invite"
      ? "你收到了团队知识库邀请。"
      : input.type === "recovery"
        ? "你发起了重置密码请求，请在 1 小时内完成。"
        : "请验证你的邮箱以完成注册。";
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to: input.email,
      subject,
      text: `${greeting}\n\n点击链接：${url.toString()}\n\n验证码：${generated.data.properties.email_otp}\n\n如果不是你发起的操作，请忽略这封邮件。`,
    });
  } catch {
    throw new MailError("邮件发送失败，请检查本地 SMTP 配置或稍后重试");
  } finally {
    transport.close();
  }
  return generated.data.user;
}
