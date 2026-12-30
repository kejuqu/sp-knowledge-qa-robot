/**
 * 聊天总结邮件发送：参数校验、幂等入队（email_outbox 唯一约束）、进程内串行队列。
 * 仅本地环境使用（路由层以 hasLocalSmtp() 门禁，线上 404）。
 */

export interface EmailSendRequest {
  idempotencyKey: string;
  to: string;
  subject: string;
  text: string;
}

export interface EmailSendResponse {
  ok: boolean;
  status: "queued" | "sent" | "failed";
  messageId?: string;
  error?: string;
}

type QueryError = { message: string; code?: string } | null;

/** 最小鸭子类型，便于测试注入 fake client。 */
export interface SupabaseLike {
  from(table: string): {
    insert(row: Record<string, unknown>): PromiseLike<{ data: unknown; error: QueryError }>;
    select(columns: string): {
      eq(column: string, value: unknown): PromiseLike<{
        data: unknown;
        error: QueryError;
      }>;
    };
    update(patch: Record<string, unknown>): {
      eq(column: string, value: unknown): PromiseLike<{ data: unknown; error: QueryError }>;
    };
  };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 行内 Markdown：**加粗**、`代码`。输入必须是已经过 escapeHtml 的文本。 */
function renderInline(escaped: string): string {
  return escaped
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`(.+?)`/g, "<code>$1</code>");
}

/**
 * 把 Markdown 正文渲染成邮件 HTML。
 * 不引入第三方 Markdown 库：先整体转义原始 HTML（杜绝注入），
 * 再只支持模型总结实际会用的有限语法（标题/列表/分隔线/加粗/代码/段落）。
 */
export function renderEmailHtml(markdown: string): string {
  const lines = escapeHtml(markdown).split("\n");
  const out: string[] = [];
  let openList: "ul" | "ol" | null = null;
  const closeList = () => {
    if (openList) {
      out.push(`</${openList}>`);
      openList = null;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    const ulItem = /^[-*]\s+(.*)$/.exec(trimmed);
    const olItem = /^\d+[.、]\s+(.*)$/.exec(trimmed);
    if (trimmed === "---" || trimmed === "***") {
      closeList();
      out.push("<hr>");
    } else if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
    } else if (ulItem) {
      if (openList !== "ul") {
        closeList();
        out.push("<ul>");
        openList = "ul";
      }
      out.push(`<li>${renderInline(ulItem[1])}</li>`);
    } else if (olItem) {
      if (openList !== "ol") {
        closeList();
        out.push("<ol>");
        openList = "ol";
      }
      out.push(`<li>${renderInline(olItem[1])}</li>`);
    } else {
      closeList();
      out.push(`<p>${renderInline(trimmed)}</p>`);
    }
  }
  closeList();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title></title>
</head>
<body style="font-family:-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;line-height:1.7;color:#1f2937;">
${out.join("\n")}
</body>
</html>`;
}

export function validateEmailSendInput(
  body: unknown,
): { ok: true; value: EmailSendRequest } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const record = body as Record<string, unknown>;
  const { idempotencyKey, to, subject, text } = record;

  if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
    return { ok: false, error: "idempotencyKey 必须是非空字符串" };
  }
  if (idempotencyKey.length > 128) {
    return { ok: false, error: "idempotencyKey 不能超过 128 字符" };
  }
  if (typeof to !== "string" || !EMAIL_PATTERN.test(to)) {
    return { ok: false, error: "to 必须是合法邮箱地址" };
  }
  if (typeof subject !== "string" || !subject.trim()) {
    return { ok: false, error: "subject 必须是非空字符串" };
  }
  if (subject.length > 200) {
    return { ok: false, error: "subject 不能超过 200 字符" };
  }
  if (typeof text !== "string" || !text.trim()) {
    return { ok: false, error: "text 必须是非空字符串" };
  }
  if (text.length > 30000) {
    return { ok: false, error: "text 不能超过 30000 字符" };
  }
  return {
    ok: true,
    value: { idempotencyKey: idempotencyKey.trim(), to: to.trim(), subject, text },
  };
}

/** Promise 链单消费者队列：任务串行执行，不并发打 SMTP。 */
export function createSerialQueue(): { enqueue(task: () => Promise<void>): Promise<void> } {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue(task: () => Promise<void>): Promise<void> {
      const run = tail.then(task, task);
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

const moduleQueue = createSerialQueue();

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function toEmailSendResponse(record: {
  status: string;
  message_id: string | null;
  error: string | null;
}): EmailSendResponse {
  if (record.status === "sent") {
    return { ok: true, status: "sent", ...(record.message_id ? { messageId: record.message_id } : {}) };
  }
  if (record.status === "failed") {
    return { ok: false, status: "failed", error: record.error ?? "邮件发送失败" };
  }
  return { ok: true, status: "queued" };
}

const MAX_ATTEMPTS = 3;

/**
 * 幂等入队：insert 撞 idempotency_key 唯一约束时返回已有记录（不重复入队、不重复发送）。
 * worker 在队列中串行执行：最多 3 次尝试，指数退避，结果回写 email_outbox。
 */
export async function submitEmailSend(deps: {
  client: SupabaseLike;
  user: { sub: string; tenantId: string };
  conversationId?: string;
  input: EmailSendRequest;
  sendMail: (args: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }) => Promise<{ messageId: string }>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<EmailSendResponse> {
  const { client, user, input } = deps;
  const { error: insertError } = await client.from("email_outbox").insert({
    idempotency_key: input.idempotencyKey,
    tenant_id: user.tenantId,
    conversation_id: deps.conversationId ?? null,
    sender_id: user.sub,
    to_email: input.to,
    subject: input.subject,
    body: input.text,
    status: "queued",
  });

  if (insertError?.code === "23505") {
    const { data } = await client
      .from("email_outbox")
      .select("status,message_id,error")
      .eq("idempotency_key", input.idempotencyKey);
    const existing = Array.isArray(data) ? data[0] : null;
    if (!existing) throw new Error("幂等记录读取失败");
    return toEmailSendResponse(existing as { status: string; message_id: string | null; error: string | null });
  }
  if (insertError) throw Object.assign(new Error(insertError.message), { code: insertError.code });

  const sleep = deps.sleep ?? defaultSleep;
  void moduleQueue
    .enqueue(async () => {
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        try {
          const { messageId } = await deps.sendMail({
            to: input.to,
            subject: input.subject,
            text: input.text,
            html: renderEmailHtml(input.text),
          });
          await client
            .from("email_outbox")
            .update({ status: "sent", message_id: messageId, attempts: attempt, sent_at: new Date() })
            .eq("idempotency_key", input.idempotencyKey);
          return;
        } catch (error) {
          lastError = error;
          if (attempt < MAX_ATTEMPTS) {
            await sleep(250 * 2 ** (attempt - 1));
          }
        }
      }
      await client
        .from("email_outbox")
        .update({
          status: "failed",
          error: lastError instanceof Error ? lastError.message : String(lastError),
          attempts: MAX_ATTEMPTS,
        })
        .eq("idempotency_key", input.idempotencyKey);
    })
    .catch((error: unknown) => {
      // worker 异常已尽力回写 failed；兜底防 unhandled rejection。
      console.error("[email] queue worker error:", error);
    });

  return { ok: true, status: "queued" };
}
