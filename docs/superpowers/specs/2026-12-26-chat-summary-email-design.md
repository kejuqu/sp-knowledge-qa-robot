# 聊天对话总结邮件发送（ReAct 工具流程）设计

日期：2026-12-26
状态：待评审

## 意图与背景

用户在桌面端本地模式的聊天中输入"总结当前内容发送给 xxx user"时，由 Agent 通过现有的 ReAct 工具调用循环（workspace-agent）完成：查找目标用户 → 生成对话总结 → 按用户指令选择"确认弹窗"或"直接发送" → SMTP 发送邮件。**仅本地环境开通，线上环境完全没有此能力**（线上部署不配置 SMTP 环境变量，工具不下发、API 不暴露）。

### 为什么这样做（约束来源）

- 桌面端本地模式加载本机运行的 web 服务（`http://app.lvh.me:3100`），SMTP 凭据放 web 应用 `.env`、服务端发送即完全本地闭环。
- 项目已有 `packages/auth/src/mail.ts`：nodemailer + `SMTP_HOST/SMTP_PORT/SMTP_SECURE/SMTP_USER/SMTP_PASSWORD/SMTP_FROM` 环境变量 + `hasLocalSmtp()` 门禁（仅 `SMTP_HOST` 存在时可用）。**复用同一套环境变量与门禁约定**，线上自然无此功能。
- 已有 `client_tool_call` 挂起/恢复机制：服务端流式到 client tool 即中断，前端执行后带 `resume: { turnMessages }` 续跑。确认弹窗正好落在前端执行环节。

## 目标

1. 复用现有 workspace-agent ReAct 循环与 client tool 挂起/恢复机制，不新建 agent 框架。
2. 两种发送路径：
   - 默认（用户没说"直接发送"）：弹出确认对话框，展示总结内容、收件人 email，均可编辑；用户点"发送"才发，点"取消"不发。
   - 用户明确说"直接发送"：跳过弹窗直接发。
3. 用户解析：按 `users.name` 在租户内匹配；**找不到或匹配多人时，弹窗让用户手动填邮箱**（用户已确认）。
4. 幂等：同一发送任务的重放（双击、网络重试、resume 重放）不会发出第二封邮件。
5. 并发：发送请求经服务端串行队列单消费者处理，不并发打 SMTP。
6. 取消：弹窗取消 = 不发起发送请求（发送前取消，无竞态）。

## 非目标

- 线上环境的任何邮件能力。
- 富文本/HTML 邮件模板系统（纯文本即可）。
- 发件箱管理 UI、发送历史页面（结果只在聊天内反馈）。
- 定时发送、抄送/密送。

## 反目标（做了就算失败）

- 模型不经确认直接触发发送（除用户明示"直接发送"外）。模型侧只能发起"请求发送"，真正的发送动作发生在前端确认之后或服务端收到明示直发的请求时。
- 线上环境向模型暴露邮件工具或邮件 API 返回非 404。

## 方案

### 1. 工具定义（packages/ai/src/workspace-tools.ts）

新增两个工具（在现有 `WORKSPACE_TOOL_DEFINITIONS` 基础上扩展）：

**服务端工具 `find_team_user`**（在 agent 循环内服务端执行）：
- 参数：`{ query: string }`（用户名字或片段）
- 行为：调用 `search_team_users(p_tenant_id, p_query)` RPC（SECURITY DEFINER，新迁移）：函数内显式校验调用者是目标租户的 active 成员，join `users` 按 `name` ilike 匹配 active 成员，limit 10，返回 `[{ id, name, email }]`。用 RPC 而非客户端 embed 查询的原因：`tenant_members` 的既有 `members_read` 策略不允许普通成员读取其他成员行，且 embed 查询存在关系歧义与 limit 先于过滤的截断问题；RPC 把作用域校验与过滤收敛在服务端。
- 结果供模型决定下一步：唯一匹配 → 填入收件人；无匹配/多人 → 仍发起发送请求但 `toEmail` 留空，由弹窗让用户手填。

**客户端工具 `send_conversation_summary`**（挂起，前端执行）：
- 参数：
  - `toName?: string` — 目标用户名（展示用）
  - `toEmail?: string` — 解析出的收件人邮箱；未知则省略
  - `subject: string` — 邮件主题
  - `content: string` — 总结正文（模型生成的 Markdown 转纯文本）
  - `direct?: boolean` — 模型仅在用户明示"直接发送"时才置 true
- 前端行为：
  - `direct !== true` → 打开确认弹窗（收件人、主题、正文均可编辑；`toEmail` 为空时收件人栏为空等待手填）。确认 → 调发送 API；取消 → 工具结果为 `{ ok: false, cancelled: true }`。
  - `direct === true` → 不调弹窗，直接调发送 API（仍需 `toEmail`，否则降级为弹窗）。
  - **direct 兜底校验**：`direct` 仅在前端校验"触发本轮工具调用的用户原话"包含明确直发表述（如"直接发送/直接发/不用确认"等）时才生效；否则即使模型置了 `direct: true` 也降级为弹窗。防御模型误读意图造成的未经确认发送。
- 客户端范围：ReAct agent 仅对 `client: "desktop"` 运行（chat route 中 `isDesktop` 分支），故此流程天然仅桌面端可用；本地浏览器直连本地 web 服务走纯 RAG，不涉及邮件工具。
- 工具结果统一为 JSON：`{ ok, status: "queued" | "sent" | "cancelled" | "failed" | "duplicate", messageId?, error? }`，如实反映"已入队"与"已送达"的区别；resume 续跑喂回模型，模型据此向用户汇报。

**门禁**：`toOpenAIToolDefinitions()` 增加可选参数（如 `enabledTools?: { email?: boolean }`），`email !== true` 时不包含 `find_team_user` / `send_conversation_summary`。`CLIENT_TOOL_NAMES` 增加新客户端工具名。

### 2. Agent（packages/ai/src/workspace-agent.ts）

- `streamWorkspaceAgent` 新增可选入参 `emailToolsEnabled?: boolean`，透传给工具定义；为 true 时在系统提示追加一条规则：用户要求把对话总结发给某用户时使用邮件工具；用户明确说"直接发送"时才置 `direct: true`；否则一律走确认弹窗。
- `WorkspaceToolName` / `ClientToolName` 类型相应扩展。

### 3. Chat API（apps/web/src/app/api/chat/route.ts）

- `const emailToolsEnabled = hasLocalSmtp()`（从 `@kqa/auth` 导入），传入 `streamWorkspaceAgent`。
- 在 `streamWorkspaceAgent` 调用中实现 `findUserByName: (query) => ...`：服务端用 supabase client 查 `users` 表（按 `tenant_id` 隔离 + `name` ilike `%query%`，limit 10）。

### 4. 发送 API（apps/web/src/app/api/email/send/route.ts，新增）

`POST /api/email/send`，body：`{ idempotencyKey, to, subject, text }`。

1. 鉴权（`getTenantUser`）。
2. **门禁**：`!hasLocalSmtp()` → 404 `FEATURE_NOT_AVAILABLE`（线上永远走这里）。
3. 校验：idempotencyKey 非空（≤128 字符）、to 邮箱格式、subject/text 长度上限。
4. **幂等**：向新表 `email_outbox` upsert（`idempotency_key` 唯一约束）。冲突 → 直接返回已有记录的结果（可能是 queued/sent/failed），不重复入队。
5. **队列**：模块级进程内串行队列（Promise 链单消费者，本地单进程 web 服务足够）。任务执行：再次读取 outbox 记录确认 status 仍为 `queued` → nodemailer 发送 → 更新 `sent` + `message_id`；失败更新 `failed` + `error` + `attempts`（最多 3 次重试，重试间隔指数退避；重试仍在队列内串行）。
6. 响应：`{ ok, status, messageId? }`。HTTP 层在入队成功后即可返回（发送异步完成），前端工具结果显示"已加入发送队列/已发送"。

幂等键生成（前端）：`${conversationId}:${toolCallId}` —— 同一工具调用的 resume 重放中保持稳定（`toolCallId` 按轮次+序号确定性生成，见 workspace-agent.ts 的 `normalizedToolCallId`）。

### 5. 数据库（supabase/migrations 新迁移）

```sql
CREATE TABLE public.email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  conversation_id uuid REFERENCES conversations(id),
  sender_id uuid NOT NULL,
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  message_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX idx_email_outbox_tenant ON public.email_outbox(tenant_id, created_at DESC);
```

### 6. 前端（apps/web）

- `lib/chat-workspace-tools.ts`：处理 `send_conversation_summary`，参数校验，生成 idempotencyKey，调 `/api/email/send`，按响应构造工具结果。复用现有 `errorResult` 模式。
- `app/(main)/chat/page.tsx`：`resolveClientToolCall` 增加分支；确认弹窗交互参照现有 `sync_documents` 确认模式（token + settle promise + abort 监听）。
- 新组件 `components/chat/send-summary-email-dialog.tsx`：收件人（可编辑，空时提示手填）、主题、正文（多行文本）编辑；「发送」「取消」按钮（带文字，非纯图标，满足 TooltipHint 规范无额外负担）。i18n 走 packages/i18n 现有模式。
- 弹窗取消：直接 resolve(false)，**不发起任何请求**——发送前取消天然无竞态。

### 7. 环境变量

复用现有：`SMTP_HOST`、`SMTP_PORT`（默认 587）、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASSWORD`、`SMTP_FROM`。本地 `.env` 示例补注释说明（若仓库有 .env.example 则更新）。

## 错误处理

- SMTP 未配置（线上）：工具不下发（模型根本不知道有此能力）；直接调 API 返回 404。
- 找不到用户/多人同名：模型以 `toEmail` 缺省发起请求 → 弹窗手填。
- 发送失败：outbox 记 `failed`，工具结果带错误信息，模型向用户说明可重试（重试 = 新的用户消息/新的工具调用，产生新 idempotency key，属用户显式重试，不算重复）。
- 弹窗期间会话被中止（abort）：与现有 sync 确认一致，按取消处理。

## 测试

- `packages/ai`：工具定义/门禁单测（email 开关开闭时定义集合、系统提示差异）；idempotency key 稳定性相关逻辑如有抽取则单测。
- `apps/web/src/app/api/email/send`：门禁 404、参数校验、幂等去重（同 key 二次请求不重复入队）、队列串行（mock transport 验证不并发）。遵循现有 `*.route.test.ts` / `*.test.ts` 模式。
- `chat-workspace-tools`：新工具参数校验与结果构造单测。
- 走 TDD（superpowers:test-driven-development）。

## 我（实现者）的决定，如有异议请提出

1. **找不到/多人同名 → 弹窗手填邮箱**（用户已明确确认）。
2. 邮件为**纯文本**（`text/plain`），主题默认取"对话总结：<会话标题前 20 字>"由模型生成。
3. 发送**异步化**：API 入队即返回，实际 SMTP 发送在队列 worker 中完成；聊天内反馈"已发送/已排队"。
4. 幂等键 = `conversationId:toolCallId`，outbox 唯一约束兜底。
5. 取消语义 = 弹窗取消不发起请求；一旦确认发送，不提供"撤回"（本地功能，outbox 留痕可审计）。
6. 进程内串行队列（本地单进程足够），不引入外部消息队列。
7. `find_team_user` 返回 email 明文（同租户内成员本就可见彼此邮箱，member 页面已有此先例）；作用域严格限定为调用者当前租户（显式 join `tenant_members`，不依赖 RLS 语义）。
8. 邮件流程天然仅桌面端：ReAct agent 只跑在 `client: "desktop"` 分支，本地浏览器访问本地服务走纯 RAG，不涉及邮件工具。
9. 工具结果如实上报 `queued` 状态，不夸大成"已发送"。

## 实施顺序

1. DB 迁移（email_outbox）。
2. packages/ai：工具定义 + agent 门禁。
3. /api/email/send 路由 + 队列 + 测试。
4. chat route 接线（findUserByName + emailToolsEnabled）。
5. 前端：工具执行 + 确认弹窗组件 + i18n。
6. 全链路本地验证（pnpm dev_desktop）。
