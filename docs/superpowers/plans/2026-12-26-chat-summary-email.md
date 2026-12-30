# 聊天总结邮件发送 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 桌面端本地模式下，用户在聊天中说"总结当前内容发送给 xxx"时，ReAct agent 查用户、生成总结、确认弹窗（可编辑）或直接发送，经 SMTP 发出；线上环境完全无此能力。

**Architecture:** 复用现有 workspace-agent 工具循环：`find_team_user` 为服务端工具（租户内 join 查询），`send_conversation_summary` 为客户端工具（挂起 → 前端弹窗/直发 → resume 喂回结果）。发送走新 API `/api/email/send`：email_outbox 表唯一约束幂等 + 进程内串行队列。门禁 = `hasLocalSmtp()`（仅本地配 SMTP 环境变量）。

**Tech Stack:** TypeScript, Next.js App Router, Supabase (RLS), LangChain tool-calling, nodemailer, node:test / vitest, next-intl (@kqa/i18n)。

**Spec:** `docs/superpowers/specs/2026-12-26-chat-summary-email-design.md`

## Global Constraints

- 邮件功能唯一的本地/线上开关是 `hasLocalSmtp()`（`packages/auth/src/mail.ts`，= `!!process.env.SMTP_HOST`）。线上不得向模型下发邮件工具，`/api/email/send` 在线上必须返回 404。
- SMTP 环境变量复用现有约定：`SMTP_HOST`、`SMTP_PORT`（默认 587）、`SMTP_SECURE === "true"`、`SMTP_USER`、`SMTP_PASSWORD`、`SMTP_FROM`。
- 幂等键格式：`${conversationId}:${toolCallId}`；`email_outbox.idempotency_key` 唯一约束兜底。
- 新 UI 字符串用 `useI18n().t("中文")`；i18n key = `"m" + sha1(中文源串).slice(0,12)`，必须同时加入 `packages/i18n/messages/{zh,en,ja}.json` 且参数占位符一致（`pnpm test:i18n` 校验）。
- 纯图标按钮必须用 `TooltipHint` + `aria-label`（AGENTS.md）；本计划一律用带文字按钮。
- 测试运行方式：`node --import tsx --test <file>`（node:test）；`packages/auth` 用 `vitest run`。
- 不执行 `git commit`（除非用户明确要求）；不重启 VS Code 插件（AGENTS.md）。

## Review Focus

1. **同一任务重复提交**（双击"发送"、网络重试、resume 重放）：相同 idempotencyKey 只入队一次、`sendMail` 只执行一次，第二次请求返回已有记录（Task 3 测试）。
2. **并发发送打爆 SMTP**：多个请求同时到达时队列串行执行，任务不重叠（Task 3 测试）。
3. **跨租户邮箱泄露**：`findTeamUsers` 必须始终带 `tenant_id` 过滤（Task 5 测试断言查询链）。
4. **模型误读"直接发送"**：无直发关键词时即使 `direct: true` 也降级弹窗（Task 6 测试）。
5. **线上直达 API**：无 SMTP 配置时路由 404，不泄露功能存在（Task 3 测试）。
6. **弹窗中途取消/关窗**：`confirm` 返回 null → 工具结果 `cancelled`，不发起任何请求（Task 6 测试）。

---

### Task 1: email_outbox 数据库迁移

**Files:**
- Create: `supabase/migrations/<timestamp>_email_outbox.sql`（用 `pnpm db:generate email_outbox` 生成骨架）

**Interfaces:**
- Produces: 表 `public.email_outbox`，列：`id uuid pk default gen_random_uuid()`、`idempotency_key text not null unique`、`tenant_id uuid not null references tenants(id)`、`conversation_id uuid references conversations(id)`、`sender_id uuid not null references users(id)`、`to_email text not null`、`subject text not null`、`body text not null`、`status text not null default 'queued' check (status in ('queued','sent','failed','cancelled'))`、`attempts integer not null default 0`、`message_id text`、`error text`、`created_at timestamptz not null default now()`、`sent_at timestamptz`；索引 `idx_email_outbox_tenant` on `(tenant_id, created_at desc)`。RLS 策略风格对齐现有迁移（如 `conversations_owner`）：`FOR ALL TO authenticated USING(...) WITH CHECK(...)`，条件为 `tenant_id` 属于当前用户 active 成员资格（`EXISTS (SELECT 1 FROM public.tenant_members m WHERE m.tenant_id=tenant_id AND m.user_id=(SELECT auth.uid()) AND m.status='active')`），并 `ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY`。

- [ ] **Step 1: 生成迁移骨架并写入建表语句**

Run: `pnpm db:generate email_outbox`
在生成的空迁移文件中写入上述表、唯一约束、索引、RLS enable 与 policy（参照 `supabase/migrations/20261101122943_supabase_platform.sql:269` 的写法）。

- [ ] **Step 2: 本地应用迁移验证**

Run: `pnpm supabase_start`（若本地 supabase 未运行）然后 `pnpm db:migrate`
Expected: 迁移成功应用；`pnpm test:db` 通过（现有脚本验证库连接）。

---

### Task 2: @kqa/ai 邮件工具定义与 agent 接线

**Files:**
- Modify: `packages/ai/src/workspace-tools.ts`
- Modify: `packages/ai/src/workspace-agent.ts`
- Modify: `packages/ai/src/index.ts`（导出 `TeamUserMatch`）
- Test: `packages/ai/src/workspace-agent.test.ts`（追加）

**Interfaces:**
- Produces:
  - `export const EMAIL_TOOL_NAMES = ["find_team_user", "send_conversation_summary"] as const;`
  - `CLIENT_TOOL_NAMES` 追加 `"send_conversation_summary"`（`ClientToolName` 自动扩展）
  - `WorkspaceToolName = ClientToolName | "search_knowledge_base" | "find_team_user"`
  - `export interface TeamUserMatch { id: string; name: string; email: string }`
  - `toOpenAIToolDefinitions(options?: { includeEmailTools?: boolean }): ...` — 默认 **false**，false 时过滤掉 `EMAIL_TOOL_NAMES`
  - `streamWorkspaceAgent(options & { emailToolsEnabled?: boolean; findTeamUser?: (query: string) => Promise<TeamUserMatch[]> })`
  - `find_team_user` 工具结果 JSON：`{ users: TeamUserMatch[] }`
- Consumes: 现有 `validateWorkspaceToolArgs`、`CLIENT_TOOL_NAME_SET` 挂起机制（workspace-agent.ts:273）。

- [ ] **Step 1: 写失败测试（追加到 workspace-agent.test.ts）**

三个测试：
1. `toOpenAIToolDefinitions()` 默认不含 `find_team_user`/`send_conversation_summary`，`toOpenAIToolDefinitions({ includeEmailTools: true })` 含两者。
2. `emailToolsEnabled: true` 且模型调用 `find_team_user` 时：`findTeamUser` 回调被执行，其结果以 `{ users: [...] }` 追加为 tool 消息，循环继续（用 `FakeToolModel` 第二轮返回纯文本 → 断言 done 事件与 tool 消息内容）。
3. `emailToolsEnabled` 缺省（false）时模型即使"请求"邮件工具，绑定给模型的工具列表也不含它们（断言 `FakeToolModel.boundTools`）。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --import tsx --test packages/ai/src/workspace-agent.test.ts`
Expected: FAIL（`EMAIL_TOOL_NAMES` / 参数未定义）。

- [ ] **Step 3: 实现 workspace-tools.ts 与 workspace-agent.ts**

- workspace-tools.ts：加 `EMAIL_TOOL_NAMES`、`TeamUserMatch`、`send_conversation_summary`（参数：`toName?: string`、`toEmail?: string`、`subject: string`、`content: string maxLength 30000`、`direct?: boolean`；required: `subject, content`）与 `find_team_user`（参数：`query: string` required）的定义；`toOpenAIToolDefinitions` 加过滤参数。
- workspace-agent.ts：`options` 加 `emailToolsEnabled`/`findTeamUser`；`bindTools` 传入过滤参数；系统提示在 `emailToolsEnabled` 时追加规则："用户要求把对话总结发给指定用户时：先调用 find_team_user 解析收件人，再调用 send_conversation_summary 发送；用户明确说'直接发送'时才置 `direct: true`，否则一律走确认弹窗"；循环内仿照 `search_knowledge_base` 分支处理 `find_team_user`（query 非空校验 → yield tool_step running → `options.findTeamUser(query)`（回调缺失时返回错误 tool 消息）→ append `{ users }` → yield tool_step done + `匹配到 N 个用户`）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --import tsx --test packages/ai/src/workspace-agent.test.ts`
Expected: PASS。

---

### Task 3: SMTP 传输复用 + `/api/email/send`（幂等 + 串行队列）

**Files:**
- Modify: `packages/auth/src/mail.ts`（抽出 `createLocalSmtpTransport`，行为不变）
- Modify: `apps/web/package.json`（加 `nodemailer` 依赖与 `@types/nodemailer` devDependency，版本对齐 packages/auth：`nodemailer 10.3.1`、`@types/nodemailer ^8.0.2`）
- Create: `apps/web/src/lib/email-send.ts`
- Create: `apps/web/src/lib/email-send.test.ts`
- Create: `apps/web/src/app/api/email/send/route.ts`

**Interfaces:**
- Consumes: `hasLocalSmtp`, `MailError` from `@kqa/auth/mail`；`getTenantUser`（`@/lib/tenant-user`）；`getSupabaseServerClient`（`@kqa/auth/next`）。
- Produces:
  - `@kqa/auth/mail` 新增 `export function createLocalSmtpTransport(): Transporter` — 未配置 `SMTP_HOST`/`SMTP_FROM` 抛 `MailError("请配置 SMTP_HOST 和 SMTP_FROM", 503)`；`sendLocalAuthEmail` 改为调用它（逻辑不变）。
  - `export interface EmailSendRequest { idempotencyKey: string; to: string; subject: string; text: string }`
  - `export function validateEmailSendInput(body: unknown): { ok: true; value: EmailSendRequest } | { ok: false; error: string }` — 限制：idempotencyKey 非空 ≤128；to 邮箱格式（`/^[^\s@]+@[^\s@]+\.[^\s@]+$/`）；subject 非空 ≤200；text 非空 ≤30000。
  - `export function createSerialQueue(): { enqueue(task: () => Promise<void>): Promise<void> }` — Promise 链单消费者，任务串行不重叠。
  - `export function toEmailSendResponse(record: { status: string; message_id: string | null; error: string | null }): { ok: boolean; status: "queued" | "sent" | "failed"; messageId?: string; error?: string }` — `queued→{ok:true,status:"queued"}`、`sent→{ok:true,status:"sent",messageId}`、`failed→{ok:false,status:"failed",error}`。
  - `export async function submitEmailSend(deps: { client: SupabaseLike; user: { sub: string; tenantId: string }; conversationId?: string; input: EmailSendRequest; sendMail: (args: { to: string; subject: string; text: string }) => Promise<{ messageId: string }>; sleep?: (ms: number) => Promise<void> }): Promise<toEmailSendResponse 的返回类型>` — 行为：insert 一行（status `queued`，含 tenant_id/sender_id/conversation_id）；若返回错误码 `23505`（唯一冲突）→ select 已有记录按 key 返回（**不重复入队**）；否则入队 worker：循环最多 3 次 `sendMail`，成功则 update `status='sent', message_id, sent_at`，失败 sleep 退避（250ms×2^n）后重试，3 次耗尽 update `status='failed', error, attempts`。
  - `POST /api/email/send`：401 未登录；`!hasLocalSmtp()` → 404 `{ error: { code: "FEATURE_NOT_AVAILABLE", ... } }`；校验失败 400；成功 200 返回 `toEmailSendResponse` 结果。
- `SupabaseLike` 为本文件内最小鸭子类型（`from(table: string): { insert/select/update 链 }`），便于测试注入。

- [ ] **Step 1: 写失败测试（email-send.test.ts）**

六个测试（全部注入 fake client / fake sendMail，不触网）：
1. `validateEmailSendInput` 接受合法输入；拒绝缺 key、坏邮箱、超长 subject/text（各断言 error 非空）。
2. `createSerialQueue`：入队 3 个任务（每个 await sleep 随机 1-5ms），记录执行区间，断言无重叠且按入队顺序完成。
3. 幂等：同一 `idempotencyKey` 连续调用 `submitEmailSend` 两次，fake `sendMail` 只被调用一次，第二次返回与第一次一致的响应。
4. 发送成功：fake `sendMail` 返回 `{ messageId: "m1" }`，响应 `{ ok: true, status: "queued" }` 且 worker 更新记录为 `sent`（断言 fake client 收到 status='sent' 的 update）。
5. 发送失败重试：fake `sendMail` 前两次 throw、第三次成功，注入 `sleep: async () => {}`，最终记录 `sent`、`attempts=3`。
6. 门禁：`delete process.env.SMTP_HOST` 时 `hasLocalSmtp()` 返回 false，设置后返回 true（锁定线上 404 门禁约定；路由本身在 `hasLocalSmtp()` 为 false 时不可达后续逻辑）。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --import tsx --test apps/web/src/lib/email-send.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 安装依赖并实现**

Run: `pnpm --filter @kqa/web add nodemailer && pnpm --filter @kqa/web add -D @types/nodemailer`
按 Interfaces 实现 `email-send.ts`、`route.ts`，并重构 `packages/auth/src/mail.ts` 抽出 `createLocalSmtpTransport`（原 transport 创建代码原样搬入；`sendLocalAuthEmail` 内部改调用）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --import tsx --test apps/web/src/lib/email-send.test.ts && pnpm --filter @kqa/auth test`
Expected: PASS（auth 既有测试不回归）。

---

### Task 4: chat 路由接线（findTeamUsers + emailToolsEnabled）

**Files:**
- Create: `apps/web/src/lib/find-team-users.ts`
- Create: `apps/web/src/lib/find-team-users.test.ts`
- Modify: `apps/web/src/app/api/chat/route.ts:263` 附近（`streamWorkspaceAgent` 调用处）

**Interfaces:**
- Consumes: `TeamUserMatch`、`streamWorkspaceAgent` 的 `emailToolsEnabled`/`findTeamUser`（Task 2）；`hasLocalSmtp` from `@kqa/auth/mail`。
- Produces:
  - `export async function findTeamUsers(client: SupabaseLike, tenantId: string, query: string): Promise<TeamUserMatch[]>` — 查询链：`client.from("tenant_members").select("users(id,name,email)").eq("tenant_id", tenantId).ilike("users.name", `%${query}%`).limit(10)`；返回展平后的 `[{ id, name, email }]`，无结果返回 `[]`。

- [ ] **Step 1: 写失败测试（find-team-users.test.ts）**

两个测试（fake client 记录链式调用参数）：
1. 调用带 `query="张三"` 时断言链上 `eq("tenant_id", "t1")`、`ilike("users.name", "%张三%")`、`limit(10)` 均被调用（防跨租户泄露回归）。
2. 查询返回嵌套行 `[{ users: { id, name, email } }]` 时展平为 `TeamUserMatch[]`；空数组 → `[]`。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --import tsx --test apps/web/src/lib/find-team-users.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 findTeamUsers 并接线 chat 路由**

- 实现 `find-team-users.ts`。
- chat 路由 `streamWorkspaceAgent({...})` 调用追加：`emailToolsEnabled: hasLocalSmtp()`、`findTeamUser: (query) => findTeamUsers(client, user.tenantId, query)`。

- [ ] **Step 4: 跑测试 + typecheck**

Run: `node --import tsx --test apps/web/src/lib/find-team-users.test.ts && pnpm --filter @kqa/web typecheck`
Expected: PASS。

---

### Task 5: 前端工具执行（直发校验 + 确认抽象）

**Files:**
- Modify: `apps/web/src/lib/chat-workspace-tools.ts`
- Modify: `apps/web/src/lib/chat-workspace-tools.test.ts`（追加）

**Interfaces:**
- Consumes: `ClientToolCallEvent`、`buildWorkspaceToolResult`、`errorResult`、`requireNonEmptyString`（同文件现有）。
- Produces:
  - `export const DIRECT_SEND_KEYWORDS: readonly string[] = ["直接发送", "直接发", "不用确认", "无需确认", "不用弹窗"];`
  - `export function isExplicitDirectSendTrigger(message: string): boolean`（includes 任一关键词）。
  - `export interface SendSummaryEmailDraft { toName?: string; toEmail?: string; subject: string; content: string }`
  - `export async function resolveSendSummaryEmailCall(call: ClientToolCallEvent, deps: { conversationId: string; triggerMessage: string; confirm: (draft: SendSummaryEmailDraft) => Promise<{ to: string; subject: string; content: string } | null>; send: (input: { idempotencyKey: string; to: string; subject: string; text: string }) => Promise<{ ok: boolean; status?: string; messageId?: string; error?: string }> }): Promise<string>` — 返回工具结果 JSON 字符串。行为：参数校验（subject/content 非空，toEmail 存在须为合法邮箱）；`useDialog = !(call.args.direct === true && isExplicitDirectSendTrigger(deps.triggerMessage) && toEmail 合法)`；`useDialog` 时 `values = await deps.confirm(draft)`，`values === null` → 返回 `{ ok: false, cancelled: true }`；否则 `idempotencyKey = \`${conversationId}:${call.toolCallId}\`` 调 `deps.send`（注意入参键名是 `text`，对应 API body 的 `text` 字段）；`send` 抛错/返回 `ok:false` → `{ ok: false, error }`；成功 → `{ ok: true, status, messageId? }`。
  - `getToolStepLabelKey` 增加：`find_team_user → "查找团队成员"`、`send_conversation_summary → "发送总结邮件"`。

- [ ] **Step 1: 写失败测试（追加到 chat-workspace-tools.test.ts）**

四个测试：
1. `direct:true` + triggerMessage 含"直接发送" + 合法 toEmail → `send` 被调、`confirm` 未被调，返回 JSON `ok:true`。
2. `direct:true` 但 triggerMessage 无关键词 → `confirm` 被调（降级弹窗）。
3. `confirm` 返回 null（用户取消）→ 结果 `ok:false, cancelled:true`，`send` 未被调。
4. `getToolStepLabelKey` 两个新映射。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 resolveSendSummaryEmailCall**

按 Interfaces 实现（email 校验正则与 Task 3 相同）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts`
Expected: PASS。

---

### Task 6: 确认弹窗组件 + chat 页面接线 + i18n

**Files:**
- Create: `apps/web/src/components/chat/send-summary-email-dialog.tsx`
- Modify: `apps/web/src/app/(main)/chat/page.tsx`（`resolveClientToolCall` 分支 + 弹窗 state + 渲染）
- Modify: `packages/i18n/messages/{zh,en,ja}.json`

**Interfaces:**
- Consumes: `resolveSendSummaryEmailCall`、`SendSummaryEmailDraft`（Task 5）；`useI18n`（`@kqa/i18n`）；`Dialog`/`Input`/`Textarea`/`Button` 从 `@kqa/ui`（对齐 `export-chat-dialog.tsx` 的用法）；页面现有 `syncConfirmation` 的 token+settle 模式（page.tsx:605 附近）。
- Produces:
  - `<SendSummaryEmailDialog open: boolean; toName?: string; toEmail?: string; subject: string; content: string; sending: boolean; error?: string; onOpenChange(open: boolean): void; onSend(values: { to: string; subject: string; content: string }): void />` — 收件人/主题可编辑 Input，正文 Textarea；本地 state 在 `open` 变 true 时用 props 重置（对齐 export 弹窗模式）；关闭（onOpenChange(false)）= 取消。
  - page.tsx 中 `send_conversation_summary` 在 `resolveClientToolCall` 内、bridge 判空**之前**处理（该工具不依赖桌面 bridge）；`confirm` 回调打开弹窗并返回 settle promise；abort 时 settle(null)（对齐 sync 确认现有 abort 处理）；`triggerMessage` 传当前发送的用户消息文本。

- [ ] **Step 1: 实现弹窗组件与 i18n key**

- 新组件（带文字按钮「发送」「取消」，无纯图标按钮）。
- 需要的源串：「发送总结邮件」（Task 5 标签）、「确认发送邮件」、「收件人」、「主题」、「正文」、「未找到对应用户，请手动填写收件人邮箱」、「发送中…」。先在三个 messages/*.json 中搜是否已有相同中文值，缺则新增；key = `"m" + sha1(源串).slice(0,12)`（用 `node -e "console.log('m'+require('crypto').createHash('sha1').update('源串').digest('hex').slice(0,12))"` 生成），en/ja 填对应翻译，参数占位符保持一致（本组均为静态串）。

- [ ] **Step 2: page.tsx 接线**

- 新增 state：`sendEmailDialog: { token: number; call: ClientToolCallEvent; sending: boolean } | null`，复用 sync 确认的 token+settle+pending 引用模式（abort 监听一并照搬）。
- `resolveClientToolCall` 开头（bridge 判空前）加分支：`pendingCall.name === "send_conversation_summary"` → 调 `resolveSendSummaryEmailCall(pendingCall, { conversationId: activeConversationId, triggerMessage: <当前用户消息>, confirm: (draft) => new Promise(...打开弹窗...), send: (input) => fetch("/api/email/send", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(input) }).then(r => r.ok ? r.json() : Promise.reject(new Error(...))) })`，结果 `buildWorkspaceToolResult(pendingCall, JSON.parse(result))`。
- 渲染 `<SendSummaryEmailDialog>`：确认时置 `sending`、 settle `{ to, subject, content }`；关闭时 settle(null) 并清 state。

- [ ] **Step 3: typecheck + i18n 校验 + 全部测试**

Run: `pnpm --filter @kqa/web typecheck && pnpm test:i18n && node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts apps/web/src/lib/email-send.test.ts apps/web/src/lib/find-team-users.test.ts && node --import tsx --test packages/ai/src/workspace-agent.test.ts`
Expected: 全部 PASS。

---

### Task 7: 文档与全量验证

**Files:**
- Modify: `README.md`（「本地 SMTP 与注册」一节补充：聊天总结邮件复用同一套 SMTP 变量，仅本地桌面模式可用）

- [ ] **Step 1: 更新 README**

补充 2-3 句：本地 SMTP 配置同时支撑"聊天总结发送邮件"功能（桌面本地模式，agent 自动解析收件人 + 确认弹窗），线上无此功能。

- [ ] **Step 2: 全量验证**

Run: `pnpm lint && pnpm typecheck && pnpm test:i18n && node --import tsx --test apps/web/src/lib/email-send.test.ts apps/web/src/lib/find-team-users.test.ts apps/web/src/lib/chat-workspace-tools.test.ts packages/ai/src/workspace-agent.test.ts && pnpm --filter @kqa/auth test`
Expected: 全部 PASS。

- [ ] **Step 3: 本地端到端冒烟（需要本地环境）**

`pnpm supabase_start` + 配置本地 `.env` SMTP 变量后 `pnpm dev_desktop`，在聊天中输入「总结当前内容发送给 <用户名>」，走通：弹窗 → 编辑 → 发送 → 聊天内反馈已发送；再试「直接发送」路径与取消路径。（冒烟结果向用户汇报，不自动化。）
