import test from "node:test";
import assert from "node:assert/strict";
import { hasLocalSmtp } from "@kqa/auth/mail";
import {
  createSerialQueue,
  submitEmailSend,
  toEmailSendResponse,
  validateEmailSendInput,
} from "./email-send";

type QueryError = { message: string; code?: string } | null;

function makeFakeClient() {
  const inserted: Array<Record<string, unknown>> = [];
  const updates: Array<{ patch: Record<string, unknown>; column: string; value: unknown }> = [];
  let insertError: QueryError = null;
  let existing: Record<string, unknown> | null = null;
  const client = {
    inserted,
    updates,
    setInsertError(error: QueryError) {
      insertError = error;
    },
    setExisting(record: Record<string, unknown> | null) {
      existing = record;
    },
    from(table: string) {
      assert.equal(table, "email_outbox");
      return {
        insert(row: Record<string, unknown>) {
          inserted.push(row);
          return Promise.resolve({ data: null, error: insertError });
        },
        select(_columns: string) {
          return {
            eq(_column: string, _value: unknown) {
              return Promise.resolve({
                data: existing ? [existing] : [],
                error: null,
              });
            },
          };
        },
        update(patch: Record<string, unknown>) {
          return {
            eq(column: string, value: unknown) {
              updates.push({ patch, column, value });
              return Promise.resolve({ data: null, error: null });
            },
          };
        },
      };
    },
  };
  return client;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

const baseInput = {
  idempotencyKey: "conv-1:call-1",
  to: "zhangsan@example.com",
  subject: "对话总结",
  text: "总结正文",
};

test("validateEmailSendInput 接受合法输入并拒绝非法输入", () => {
  const ok = validateEmailSendInput({ ...baseInput });
  assert.equal(ok.ok, true);

  const cases: Array<Record<string, unknown>> = [
    {},
    { ...baseInput, idempotencyKey: "" },
    { ...baseInput, idempotencyKey: "x".repeat(129) },
    { ...baseInput, to: "not-an-email" },
    { ...baseInput, subject: "" },
    { ...baseInput, subject: "x".repeat(201) },
    { ...baseInput, text: "" },
    { ...baseInput, text: "x".repeat(30001) },
  ];
  for (const body of cases) {
    const result = validateEmailSendInput(body);
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(body).slice(0, 60)}`);
  }
});

test("createSerialQueue 串行执行任务且不重叠", async () => {
  const queue = createSerialQueue();
  const running: number[] = [];
  const finished: number[] = [];
  const overlapFree: boolean[] = [];

  const makeTask = (id: number, delay: number) => () =>
    new Promise<void>((resolve) => {
      running.push(id);
      overlapFree.push(running.length <= 1);
      setTimeout(() => {
        running.splice(running.indexOf(id), 1);
        finished.push(id);
        resolve();
      }, delay);
    });

  await Promise.all([
    queue.enqueue(makeTask(1, 5)),
    queue.enqueue(makeTask(2, 1)),
    queue.enqueue(makeTask(3, 3)),
  ]);

  assert.deepEqual(finished, [1, 2, 3], "按入队顺序完成");
  assert.ok(overlapFree.every(Boolean), "任务执行不重叠");
});

test("renderEmailHtml 将 Markdown 正文渲染为 HTML 并转义原始 HTML", async () => {
  const { renderEmailHtml } = await import("./email-send");
  const html = renderEmailHtml("# 标题\n\n**加粗** 重点\n\n<script>alert(1)</script>");
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /<strong>加粗<\/strong>/);
  // 原始 HTML 必须先转义再渲染，绝不能作为标签进入邮件
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("submitEmailSend worker 发送时携带 HTML 版本正文", async () => {
  const client = makeFakeClient();
  await submitEmailSend({
    client,
    user: { sub: "u1", tenantId: "t1" },
    input: { ...baseInput, text: "**加粗**内容" },
    sendMail: async (args) => {
      assert.equal(args.text, "**加粗**内容", "纯文本版本保留原始 Markdown 作兜底");
      assert.match(args.html, /<strong>加粗<\/strong>/, "应同时发送 HTML 版本");
      return { messageId: "m1" };
    },
  });
  await flush();
  assert.equal(client.updates.at(-1)?.patch.status, "sent");
});

test("submitEmailSend 幂等：相同 idempotencyKey 不重复发送", async () => {
  const client = makeFakeClient();
  let sendCount = 0;
  const sendMail = async () => {
    sendCount += 1;
    return { messageId: `m${sendCount}` };
  };
  const deps = {
    client,
    user: { sub: "u1", tenantId: "t1" },
    conversationId: "c1",
    input: baseInput,
    sendMail,
  };

  const first = await submitEmailSend(deps);
  await flush();
  assert.equal(first.status, "queued");

  // 第二次相同 key：insert 撞唯一约束，返回已有记录，不再入队
  client.setInsertError({ message: "duplicate key", code: "23505" });
  client.setExisting({ status: "sent", message_id: "m1", error: null });
  const second = await submitEmailSend(deps);
  await flush();

  assert.equal(sendCount, 1, "sendMail 只能被调用一次");
  assert.deepEqual(second, { ok: true, status: "sent", messageId: "m1" });
});

test("submitEmailSend 成功路径：入队返回 queued，worker 更新为 sent", async () => {
  const client = makeFakeClient();
  const response = await submitEmailSend({
    client,
    user: { sub: "u1", tenantId: "t1" },
    input: baseInput,
    sendMail: async (args) => {
      assert.equal(args.to, baseInput.to);
      assert.equal(args.subject, baseInput.subject);
      assert.equal(args.text, baseInput.text);
      assert.equal(typeof args.html, "string");
      return { messageId: "m1" };
    },
  });
  await flush();

  assert.deepEqual(response, { ok: true, status: "queued" });
  const lastUpdate = client.updates.at(-1);
  assert.equal(lastUpdate?.patch.status, "sent");
  assert.equal(lastUpdate?.patch.message_id, "m1");
  assert.ok(lastUpdate?.patch.sent_at instanceof Date);
});

test("submitEmailSend 失败重试 3 次后成功", async () => {
  const client = makeFakeClient();
  let attempts = 0;
  await submitEmailSend({
    client,
    user: { sub: "u1", tenantId: "t1" },
    input: baseInput,
    sleep: async () => {},
    sendMail: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("SMTP down");
      return { messageId: "m3" };
    },
  });
  await flush();

  assert.equal(attempts, 3);
  const lastUpdate = client.updates.at(-1);
  assert.equal(lastUpdate?.patch.status, "sent");
  assert.equal(lastUpdate?.patch.attempts, 3);
});

test("submitEmailSend 3 次均失败记录 failed 与 error", async () => {
  const client = makeFakeClient();
  await submitEmailSend({
    client,
    user: { sub: "u1", tenantId: "t1" },
    input: baseInput,
    sleep: async () => {},
    sendMail: async () => {
      throw new Error("SMTP unreachable");
    },
  });
  await flush();

  const lastUpdate = client.updates.at(-1);
  assert.equal(lastUpdate?.patch.status, "failed");
  assert.match(String(lastUpdate?.patch.error), /SMTP unreachable/);
  assert.equal(lastUpdate?.patch.attempts, 3);
});

test("toEmailSendResponse 如实映射记录状态", () => {
  assert.deepEqual(toEmailSendResponse({ status: "queued", message_id: null, error: null }), {
    ok: true,
    status: "queued",
  });
  assert.deepEqual(
    toEmailSendResponse({ status: "sent", message_id: "m1", error: null }),
    { ok: true, status: "sent", messageId: "m1" },
  );
  assert.deepEqual(
    toEmailSendResponse({ status: "failed", message_id: null, error: "boom" }),
    { ok: false, status: "failed", error: "boom" },
  );
});

test("hasLocalSmtp 仅依赖 SMTP_HOST 环境变量（线上门禁）", () => {
  const original = process.env.SMTP_HOST;
  try {
    delete process.env.SMTP_HOST;
    assert.equal(hasLocalSmtp(), false);
    process.env.SMTP_HOST = "smtp.local";
    assert.equal(hasLocalSmtp(), true);
  } finally {
    if (original === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = original;
  }
});

test("POST /api/email/send 无 SMTP 时匿名请求也返回 404（门禁先于鉴权）", async () => {
  const original = process.env.SMTP_HOST;
  try {
    delete process.env.SMTP_HOST;
    const { POST } = await import("../app/api/email/send/route");
    const response = await POST(
      new Request("http://localhost/api/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(baseInput),
      }),
    );
    assert.equal(response.status, 404);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, "FEATURE_NOT_AVAILABLE");
  } finally {
    if (original === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = original;
  }
});
