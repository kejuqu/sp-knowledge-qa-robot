import { NextResponse } from "next/server";
import { getSupabaseServerClient } from "@kqa/auth/next";
import { hasLocalSmtp, sendLocalAuthEmail, MailError } from "@kqa/auth/mail";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email))
    return NextResponse.json({ error: "请输入有效邮箱" }, { status: 400 });

  // 生产环境暂未开放找回密码，保留现有逻辑
  if (process.env.APP_ENV === "production")
    return NextResponse.json({ error: "当前环境暂不支持找回密码" }, { status: 501 });

  try {
    if (hasLocalSmtp()) {
      // ignoreUnknownUser：SMTP 路径下对未注册邮箱静默跳过，避免暴露账号是否已注册
      await sendLocalAuthEmail({ type: "recovery", email, ignoreUnknownUser: true });
    } else {
      const client = await getSupabaseServerClient();
      const { error } = await client.auth.resetPasswordForEmail(email);
      if (error)
        return NextResponse.json(
          { error: "重置邮件发送失败，请稍后重试" },
          { status: error.status === 429 ? 429 : 502 },
        );
    }
    return NextResponse.json({ ok: true, emailDelivery: hasLocalSmtp() ? "smtp" : "local" });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof MailError ? error.message : "邮箱服务暂时不可用" },
      { status: error instanceof MailError ? error.status : 503 },
    );
  }
}
