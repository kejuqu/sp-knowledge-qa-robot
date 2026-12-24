# 聊天内工作空间 Agent（Function Tools 落地到本地）— 设计文档

日期：2026-12-15
分支：`feat/support-excel-import-and-chat`

## 1. 背景与目标

桌面端已具备工作目录管理、知识库同步（`<workspace>/knowledge-base/`）与聊天导出（`<workspace>/chat-exports/`），但聊天里的导出依赖关键词正则 + 单次结构化意图判断（`packages/ai/src/export-intent.ts`），无法把「检索云端知识库 → 同步原文到本地 → 整理内容并保存 → 打开结果」串成一句话完成的闭环。

本次目标：在 Electron 桌面端引入标准 Function Tools 循环，让用户在聊天中用自然语言完成云端知识库与对话内容的本地落地，所有写磁盘操作均需用户在确认卡片中点击确认。

## 2. 已确认的产品决策

- **典型指令**：「把知识库里‘报销制度’相关的文档同步到本地，再整理成一份入职指引 Word 存到工作空间，最后帮我打开文件夹。」
- **只读工具自动执行**：检索知识库、列出工作目录、打开文件夹无需弹窗确认，仅在消息流中显示可折叠的工具步骤。
- **写工具先确认后执行**：同步文档（`sync_documents`）、导出文件（`export_workspace_document`）先在聊天流中弹出确认卡片，用户确认后才调用 Electron IPC 写磁盘；用户取消也会作为工具结果回传给模型，由模型正常收尾回复。
- **浏览器端降级**：非桌面端（无 `window.desktop`）保持现有 RAG 问答流程不变，不注册本地工具。
- **刷新即丢弃未确认卡片**：与现有导出卡片一致，待确认的工具调用为客户端临时状态，不做数据库迁移。

## 3. 非目标与边界

- 不开放任意路径读写，不新增本地文件读取/删除工具。
- 文件写入仅限现有 `<workspace>/chat-exports/` 与 `<workspace>/knowledge-base/` 两个子目录。
- 工具导出的范围仅支持「整理稿（summary，模型直接产出 Markdown 正文）」与「整个会话（conversation）」；单条回答导出仍走界面按钮。
- 单轮对话最多执行 6 轮模型推理，防止工具死循环。

## 4. 总体架构

```text
[聊天页 send()]
   │ POST /api/chat { conversationId?, message, documentIds?, client: "desktop", resume? }
   ▼
[Next.js /api/chat] ── 仅桌面端进入 streamWorkspaceAgent 工具循环
   │ 1. 模型 bindTools(WORKSPACE_TOOLS) 流式推理
   │ 2. 云端工具 search_knowledge_base：服务端直接执行 searchDocumentVectors，累积 citations，继续循环
   │ 3. 本地工具 list_workspaces / sync_documents / export_workspace_document / open_workspace_location：
   │    下发 NDJSON { type: "client_tool_call", toolCallId, name, args, turnMessages } 并结束本次 HTTP 流
   ▼
[前端工具编排]
   ├─ 只读工具：直接调用 window.desktop.workspaces.* → 得到结果
   └─ 写工具：渲染确认卡片（复用 ExportOptionsForm）→ 用户确认/取消 → 调用或返回取消结果
   │ 携带 resume: { turnMessages }（含本次工具结果 ToolMessage）再次 POST /api/chat
   ▼
[服务端继续循环] → 直到模型输出最终回答：流式下发 delta，落库 assistant 消息 + citations
```

### 4.1 关键安全修复：局部同步不得清空其他已同步文件

现有 `syncKnowledgeBase`（`apps/desktop/src/main/knowledge-sync.ts`）在收到子集 `documentIds` 时，会把清单中未包含的受管文件当作「服务端已删除」全部清理。AI 按主题同步少量文档时绝不能误删用户已同步的其他文件：
- `syncKnowledgeBase` 新增可选参数 `prune?: boolean`（默认 `true` 保持手动全量同步行为）。
- 当传入 `documentIds` 局部同步时，传 `prune: false`：只更新/新增本次选中的文档，保留清单中未选中项，不执行全局清理。

### 4.2 工具定义（`packages/ai/src/workspace-tools.ts`）

采用标准 JSON Schema 定义（与现有 `withStructuredOutput` 一致），直接传给 LangChain `ChatOpenAI.bindTools()`，不新增依赖：

1. `search_knowledge_base`（云端）：`{ query: string }` → 返回检索片段与 `documentId`。
2. `list_workspaces`（本地只读）：`{}` → 返回 `[{ id, name, path, lastSyncedAt? }]`。
3. `sync_documents`（本地写）：`{ workspaceId: string, documentIds?: string[] }` → 省略 `documentIds` 为全量同步（`prune: true`），传入为局部同步（`prune: false`）。
4. `export_workspace_document`（本地写）：`{ workspaceId: string, format: "docx"|"pdf"|"md"|"txt"|"html"|"xlsx", fileName: string, title: string, scope: "conversation"|"summary", content?: string, includeCitations?: boolean }`
   - `scope: "summary"` 时 `content` 必填（模型整理的 Markdown 正文，上限 30000 字符），前端复用 `buildDraftExportSnapshot` 组装单条 assistant 消息；即使当前会话还没有历史消息也能导出整理稿。
   - `scope: "conversation"` 时前端从 React Query 缓存读取会话消息，复用 `buildExportSnapshot`。
   - 若用户未提供任何工作目录（`workspaceId` 为空或列表为空），前端先唤起系统目录选择器（复用 `exportChatWithWorkspace`）。
5. `open_workspace_location`（本地只读）：`{ workspaceId: string, target: "root"|"knowledge-base"|"chat-exports", fileName?: string }` → 复用 `workspaces.open` / `openChatExports` / `openChatExportFile`。

Electron 主进程与 preload **无需新增 IPC 接口**，全部复用现有 `DesktopBridge.workspaces`。

### 4.3 无状态续跑协议（Stateless Resume）

为避免在用户确认弹窗期间长时间挂起 HTTP 流，且无需新增数据库表：
- 服务端只把「本轮对话产生的中间工具消息」定义为可序列化类型 `ToolLoopMessage`：
  - `{ role: "assistant", content: string, toolCalls: Array<{ id, name, args }> }`
  - `{ role: "tool", toolCallId, name, content }`
- 遇到本地工具调用时，服务端下发 `client_tool_call`（附带截至目前的 `turnMessages`）并正常结束流。
- 前端执行完（或用户取消）后，将追加了一条 `{ role: "tool", ... }` 的 `turnMessages` 通过 `POST /api/chat` 的 `resume` 字段发回。
- 服务端校验 `resume.turnMessages`（最多 20 条、单条工具结果 ≤ 50KB、仅允许 `assistant`/`tool` 角色、工具名必须在白名单内），从数据库重新读取历史消息（含本轮用户消息），转换后拼在 `turnMessages` 前继续推理。
- 只有在模型最终输出文本（无本地工具待执行）时，才将 assistant 消息及去重后的 `citations` 落库。

### 4.4 前端模块划分

- `apps/web/src/lib/chat-stream.ts`：NDJSON 解析新增 `onToolStep`、`onClientToolCall` 事件。
- `apps/web/src/lib/chat-workspace-tools.ts`：纯函数/桥接执行器（参数校验、只读工具执行、整理稿/会话快照转换、取消结果构造），可脱离 React 单测。
- `apps/web/src/components/chat/chat-tool-steps.tsx`：折叠展示本轮已执行的工具步骤。
- `apps/web/src/components/chat/workspace-tool-card.tsx`：`sync_documents` 内联确认卡片，以及复用 `ExportOptionsForm` 的导出确认卡片。
- `apps/web/src/app/(main)/chat/page.tsx`：在 `send()` 中驱动「流结束 → 执行本地工具 → resume 续跑」循环，管理确认卡片 Promise 状态。

## 5. 测试与验证

- `@kqa/desktop`（Vitest）：局部同步保留未选中文件；全量同步仍清理已删除文档。
- `@kqa/ai`（`node --import tsx --test`）：工具 schema 完整性、`turnMessages` 校验与 LangChain 消息转换、mock 模型下的「检索 → 本地调用暂停 → 续跑 → 最终回答并累积引用」循环、非法工具名/参数兜底。
- `@kqa/web`（`node --import tsx --test`）：NDJSON 新事件解析、只读工具执行与错误兜底、导出工具参数到 `DesktopChatExportPayload` 的转换、取消结果格式。
- 手动验证：`pnpm dev_desktop` 下测试一句话同步+导出+打开、取消同步、无工作目录时选择目录、纯网页端无本地工具入口。

## 6. 留给实现者的细节

- 工具步骤与确认卡片的具体 Tailwind 样式（遵循 `@kqa/ui` 现有组件与暗色主题）。
- 模型 system prompt 中关于何时使用工具、禁止编造本地路径的具体措辞。
