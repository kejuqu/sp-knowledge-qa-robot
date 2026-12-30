import { NextResponse } from "next/server";
import { createLocalSmtpTransport, hasLocalSmtp } from "@kqa/auth/mail";
import { getSupabaseServerClient } from "@kqa/auth/next";
import { getTenantUser } from "@/lib/tenant-user";
import { submitEmailSend, validateEmailSendInput, type SupabaseLike } from "@/lib/email-send";
import { serverLogger } from "@/server/logger";

function jsonError(status: number, code: string, title: string, description: string) {
  return NextResponse.json({ error: { code, title, description } }, { status });
}

/**
 * POST /api/email/send
 * 仅本地环境可用（未配置 SMTP 时 404）。body: { idempotencyKey, to, subject, text }。
 * 幂等：email_outbox.idempotency_key 唯一约束，重复请求返回已有结果。
 */
/**
 * 进程级复用的本地 SMTP 连接：worker 在入队后异步发送，不能随请求关闭。
 * 未配置 SMTP 时 createLocalSmtpTransport 抛错，但调用前已有 hasLocalSmtp() 门禁。
 */
/** 结构化的最小发送接口，避免 nodemailer 深泛型实例化。 */
interface SmtpSender {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ messageId?: string }>;
}

let transportCache: SmtpSender | null = null;
function getTransport(): SmtpSender {
  return (transportCache ??= createLocalSmtpTransport() as unknown as SmtpSender);
}

export async function POST(request: Request) {
  // 线上环境（无本地 SMTP 配置）没有此功能：先于鉴权返回 404，不暴露路由存在。
  if (!hasLocalSmtp()) {
    return jsonError(404, "FEATURE_NOT_AVAILABLE", "Not Found", "当前环境不支持发送邮件");
  }

  const user = await getTenantUser();
  if (!user)
    return jsonError(401, "UNAUTHORIZED", "Unauthorized", "未登录或登录已过期，请重新登录");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "INVALID_REQUEST", "Invalid Request", "请求体必须是 JSON");
  }
  const parsed = validateEmailSendInput(body);
  if (!parsed.ok) return jsonError(400, "INVALID_REQUEST", "Invalid Request", parsed.error);

  const client = await getSupabaseServerClient();
  try {
    const response = await submitEmailSend({
      // SupabaseClient 结构满足 SupabaseLike；显式收窄避免深泛型交叉检查（TS2589）。
      client: client as unknown as SupabaseLike,
      user: { sub: user.sub, tenantId: user.tenantId },
      input: parsed.value,
      sendMail: async (args) => {
        const info = await getTransport().sendMail({
          from: process.env.SMTP_FROM!,
          to: args.to,
          subject: args.subject,
          text: args.text,
          html: args.html,
        });
        return { messageId: info.messageId || "unknown" };
      },
    });
    return NextResponse.json(response);
  } catch (error) {
    serverLogger.error("[email] send failed:", error);
    return jsonError(500, "INTERNAL_ERROR", "Internal Server Error", "邮件发送失败，请稍后重试");
  }
}
