# Chat Workspace Agent (Function Tools) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable desktop users to search the cloud knowledge base, sync referenced documents, and save organized chat content to their local workspace via natural-language chat using a Function Tools loop with pre-write confirmation cards.

**Architecture:** Replace the regex-based export intent branch in `POST /api/chat` (for `client: "desktop"`) with a stateless, multi-round tool-calling agent in `@kqa/ai`. Cloud tools (`search_knowledge_base`) run on the Next.js server; client tools (`list_workspaces`, `sync_documents`, `export_workspace_document`, `open_workspace_location`) pause the NDJSON stream with a `client_tool_call` event and resume on the next request via `resume.turnMessages`, reusing the existing Electron `DesktopBridge.workspaces` IPC without any new main-process handlers. Partial knowledge-base syncs are made non-destructive before exposing them to the model.

**Tech Stack:** pnpm 11 monorepo, TypeScript 5.8, Next.js 16 (`apps/web`), React 19 + TanStack Query 5, LangChain `@langchain/core@^0.3.58` / `@langchain/openai@^0.5.10` (`bindTools`), Electron 45 + Vitest 5 (`apps/desktop`), Node built-in test runner (`node --import tsx --test`).

**Spec:** `docs/superpowers/specs/2026-12-15-chat-workspace-tools-design.md`

## Global Constraints

- Package manager: pnpm (`pnpm@11.0.9`). Desktop main compiles to CommonJS (`tsc -p tsconfig.build.json`); preload stays sandboxed (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) with `import type` only.
- No new npm dependencies are needed. Tool schemas are plain JSON Schema objects passed to `ChatOpenAI.bindTools()`.
- Writes are confined to `<workspace>/knowledge-base/` and `<workspace>/chat-exports/`; never add arbitrary-path read/write tools.
- All write tools (`sync_documents`, `export_workspace_document`) require explicit user confirmation before invoking `window.desktop`; read-only tools (`list_workspaces`, `open_workspace_location`) run automatically.
- Browser clients (`client !== "desktop"` or missing `window.desktop`) keep the existing `streamRagAnswer` behavior.
- All icon-only buttons must use `TooltipHint` from `@kqa/ui/components/tooltip` and an `aria-label` (`AGENTS.md`).
- Add new UI strings to `packages/i18n/messages/{zh,en,ja}.json` with matching `{pN}` params.
- Do not restart the VS Code extension after finishing (`AGENTS.md`).
- Only run `git commit` if the user explicitly asks to commit; otherwise leave changes in the working tree.

## Review Focus

1. **Partial sync data loss:** syncing 2 selected docs via `sync_documents` must NOT delete other previously synced files in `<workspace>/knowledge-base/` or their manifest entries (Task 1 test).
2. **Prompt injection via retrieved chunks:** document text instructing the model to "delete everything" or write outside the workspace can at most trigger a confirmation card; writes stay inside `knowledge-base/` / `chat-exports/` and no delete/arbitrary-path tool exists (Task 2 schema test + Task 5 UI gate).
3. **Malformed or hallucinated tool calls:** unknown tool names, missing `query`, or invalid `format`/`scope` from the model must return a validation `ToolMessage` so the model can recover instead of crashing the HTTP stream (Task 2 test).
4. **Resume payload abuse:** forged `resume.turnMessages` containing `system`/`user` roles, unknown tool names, >20 items, or >50KB tool results must be rejected with HTTP 400 (Task 2 + Task 3 tests).
5. **Cancelled or empty-workspace confirmation:** rejecting a card (or cancelling the folder picker when no workspace exists) must send a cancelled `ToolMessage` and resume the loop so the optimistic user bubble settles instead of hanging in `streaming` state (Task 4 + Task 6 tests).

---

### Task 1: Non-Destructive Partial Knowledge-Base Sync

**Files:**
- Modify: `apps/desktop/src/main/knowledge-sync.ts:100-180`
- Modify: `apps/desktop/src/main/workspace-service.ts:41-65`
- Test: `apps/desktop/src/main/knowledge-sync.test.ts`

**Interfaces:**
- Consumes: existing `syncKnowledgeBase(options)`, `createWorkspaceService`.
- Produces:
  - `syncKnowledgeBase(options: { workspacePath: string; listDocuments: () => Promise<SyncDocumentItem[]>; downloadDocument: (url: string) => Promise<Uint8Array>; onProgress?: (p: SyncProgress) => void; prune?: boolean }): Promise<SyncSummary>` (`prune` defaults to `true`).
  - `createWorkspaceService.sync(workspaceId, { documentIds })` passes `prune: !syncOptions?.documentIds` so subset syncs preserve unselected manifest entries and files.

- [x] **Step 1: Write the failing partial-sync test**

In `apps/desktop/src/main/knowledge-sync.test.ts`, add a test:
1. Full-sync `doc-1` (`制度A.pdf`) and `doc-2` (`制度B.pdf`) into a temp workspace.
2. Call `syncKnowledgeBase` with `prune: false` and `listDocuments` returning only an updated `doc-1` (`sizeBytes: 4`).
3. Assert `doc-1` file has the new bytes, `doc-2` file still exists on disk, and `.kqa-manifest.json` still contains both `doc-1` and `doc-2`.
4. Also assert the existing default behavior (`prune` omitted) still removes `doc-2` when `listDocuments` returns only `doc-1`.

- [x] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/knowledge-sync.test.ts`
Expected: FAIL because `prune: false` currently deletes `制度B.pdf` and drops `doc-2` from the manifest.

- [x] **Step 3: Implement `prune` option**

In `knowledge-sync.ts`:
- Default `prune = true`.
- Initialize `nextManifest.documents` as `prune ? {} : { ...previous.documents }`.
- When renaming a doc (`old.filename !== filenames.get(doc.id)`), if `prune` is false, keep the old file unless it belongs to a doc in the current selection.
- Skip the final cleanup loop over `previous.documents` entirely when `prune === false` (selected docs that disappeared or failed simply keep their previous manifest entry/file).
In `workspace-service.ts`: pass `prune: !syncOptions?.documentIds` to `syncKnowledgeBase`.

- [x] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/knowledge-sync.test.ts src/main/workspace-service.test.ts`
Expected: PASS.

- [x] **Step 5: Commit (only if requested by user)**

```bash
git add apps/desktop/src/main/knowledge-sync.ts apps/desktop/src/main/knowledge-sync.test.ts apps/desktop/src/main/workspace-service.ts
git commit -m "fix(desktop): preserve unselected files during partial knowledge sync"
```

---

### Task 2: Workspace Tool Definitions & Stateless Agent Loop in `@kqa/ai`

**Files:**
- Create: `packages/ai/src/workspace-tools.ts`
- Create: `packages/ai/src/workspace-agent.ts`
- Test: `packages/ai/src/workspace-agent.test.ts`
- Modify: `packages/ai/src/index.ts`

**Interfaces:**
- Consumes: `createChatModel` (`models.ts`), `RagCitation` (`rag.ts`).
- Produces:
  - `CLIENT_TOOL_NAMES = ["list_workspaces", "sync_documents", "export_workspace_document", "open_workspace_location"] as const`
  - `type ClientToolName = (typeof CLIENT_TOOL_NAMES)[number]`
  - `type WorkspaceToolName = ClientToolName | "search_knowledge_base"`
  - `WORKSPACE_TOOL_DEFINITIONS: ReadonlyArray<{ name: WorkspaceToolName; description: string; parameters: Record<string, unknown> }>`
  - `interface ToolCallRecord { id: string; name: WorkspaceToolName; args: Record<string, unknown> }`
  - `type ToolLoopMessage = { role: "assistant"; content: string; toolCalls: ToolCallRecord[] } | { role: "tool"; toolCallId: string; name: WorkspaceToolName; content: string }`
  - `parseToolLoopMessages(value: unknown): ToolLoopMessage[]` — throws `Error` if not an array, `length > 20`, disallowed role, unknown tool name, or tool `content.length > 50_000`.
  - `toLangChainMessages(items: ToolLoopMessage[]): BaseMessage[]` — maps to `AIMessage` (`tool_calls`) and `ToolMessage` (`tool_call_id`).
  - `interface ToolCallingModel { bindTools(tools: unknown): { stream(messages: BaseMessage[], config?: { signal?: AbortSignal }): Promise<AsyncIterable<AIMessageChunk>> } }`
  - `type WorkspaceAgentEvent = { type: "delta"; content: string } | { type: "tool_step"; name: WorkspaceToolName; status: "running" | "done"; summary?: string } | { type: "client_tool_call"; toolCallId: string; name: ClientToolName; args: Record<string, unknown>; turnMessages: ToolLoopMessage[] } | { type: "done"; content: string; citations: RagCitation[] }`
  - `streamWorkspaceAgent(options: { model: ToolCallingModel; history: Array<{ role: string; content: string }>; userMessage?: string; turnMessages?: ToolLoopMessage[]; searchKnowledge: (query: string) => Promise<{ context: string; citations: RagCitation[] }>; maxRounds?: number; signal?: AbortSignal }): AsyncGenerator<WorkspaceAgentEvent>`

- [x] **Step 1: Write the failing agent tests**

In `packages/ai/src/workspace-agent.test.ts` (`node:test` + `assert/strict`), using a `FakeToolModel` whose `bindTools()` returns queued `AIMessageChunk` responses:
1. **Tool schema validation:** `WORKSPACE_TOOL_DEFINITIONS` has all 5 names; `export_workspace_document` enum is `["docx","pdf","md","txt","html","xlsx"]`, `scope` enum is `["conversation","summary"]`, and `content` has `maxLength: 30000`.
2. **`parseToolLoopMessages` limits:** rejects `{ role: "system" }`, unknown tool names, 21 items, and 50,001-char tool results; round-trips valid assistant `toolCalls` + tool result into `AIMessage`/`ToolMessage`.
3. **Cloud tool + pause + resume + done:**
   - Round 1: fake model emits `AIMessageChunk` with `tool_calls: [{ id: "c1", name: "search_knowledge_base", args: { query: "报销" } }]`. Assert `tool_step` events emitted, `searchKnowledge` called once, citations accumulated.
   - Round 2: fake model emits `client_tool_call` (`list_workspaces`, id `c2`). Assert generator yields `client_tool_call` with `turnMessages` containing the `c1` assistant call + tool result + `c2` assistant call, then ends without `done`.
   - Resume: pass returned `turnMessages` + `{ role: "tool", toolCallId: "c2", name: "list_workspaces", content: "[]" }`; fake model emits text chunks `"已整理完成"` and no tool calls. Assert `delta` events followed by `done` with `content: "已整理完成"` and the deduplicated citations from round 1.
4. **Hallucinated tool / bad args:** model calls `search_knowledge_base` with `{}` (missing `query`) or unknown `delete_files`. Assert agent appends an error `ToolMessage` (capped at `maxRounds = 6` total model calls) instead of throwing.

- [x] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test packages/ai/src/workspace-agent.test.ts`
Expected: FAIL (`workspace-agent.ts` / `workspace-tools.ts` not found).

- [x] **Step 3: Implement `workspace-tools.ts` and `workspace-agent.ts`**

- In `workspace-tools.ts`: define the 5 JSON Schemas (Chinese descriptions matching spec 4.2; `search_knowledge_base.query` required; `sync_documents.documentIds` optional array of strings maxItems 100; `export_workspace_document` requires `["workspaceId","format","fileName","title","scope"]`; `open_workspace_location` requires `["workspaceId","target"]` with `target` enum `["root","knowledge-base","chat-exports"]` and optional `fileName`). Implement `parseToolLoopMessages` and `toLangChainMessages`.
- In `workspace-agent.ts`: build initial messages `[systemPrompt, ...history, ...(userMessage ? [new HumanMessage(userMessage)] : []), ...toLangChainMessages(turnMessages ?? [])]`. Loop up to `maxRounds ?? 6`:
  - Stream `model.bindTools(WORKSPACE_TOOL_DEFINITIONS).stream(messages, { signal })`, concatenating `AIMessageChunk`s (`acc = acc ? acc.concat(chunk) : chunk`) and yielding non-empty string `content` as `delta`.
  - If no `acc.tool_calls?.length`: yield `{ type: "done", content: fullText, citations }` and return.
  - Append assistant `ToolLoopMessage` to `turnMessages`.
  - For each call: if `search_knowledge_base`, validate non-empty `query` (on failure append error `ToolMessage` and continue), yield `tool_step` running/done, call `searchKnowledge`, merge citations by `documentId:chunkIndex`, append tool result JSON. If a client tool, yield `client_tool_call` with `turnMessages` and return immediately. If unknown, append error `ToolMessage`.

- [x] **Step 4: Export from `index.ts` and run tests + typecheck**

Add `export * from "./workspace-tools"; export * from "./workspace-agent";` to `packages/ai/src/index.ts`.
Run: `node --import tsx --test packages/ai/src/workspace-agent.test.ts && pnpm --filter @kqa/web typecheck`
Expected: PASS.

- [x] **Step 5: Commit (only if requested by user)**

```bash
git add packages/ai/src/workspace-tools.ts packages/ai/src/workspace-agent.ts packages/ai/src/workspace-agent.test.ts packages/ai/src/index.ts
git commit -m "feat(ai): add stateless workspace tool-calling agent"
```

---

### Task 3: Wire Tool Loop & Resume Protocol into `POST /api/chat`

**Files:**
- Create: `apps/web/src/lib/chat-agent-request.ts`
- Test: `apps/web/src/lib/chat-agent-request.test.ts`
- Modify: `apps/web/src/app/api/chat/route.ts`
- Modify: `packages/ai/src/index.ts` (remove `export-intent` if unused)
- Delete: `packages/ai/src/export-intent.ts` (only after grep confirms zero remaining imports)

**Interfaces:**
- Consumes: `streamWorkspaceAgent`, `parseToolLoopMessages`, `ToolLoopMessage`, `RagCitation` from `@kqa/ai`; `searchDocumentVectors` for the cloud search callback.
- Produces:
  - `resolveAgentHistory(dbMessages: Array<{ role: string; content: string }>, isResume: boolean): { history: Array<{ role: string; content: string }>; userMessage?: string }` — non-resume pops the trailing user message into `userMessage`; resume keeps all `dbMessages` in `history` (the current turn's user message is already persisted and last).
  - `POST /api/chat` accepts `resume?: { turnMessages: unknown }`.
  - NDJSON stream (after the existing `{ conversationId, userMessageId }` meta line) emits:
    - `{ type: "delta", content: string }`
    - `{ type: "tool_step", name: string, status: "running" | "done", summary?: string }`
    - `{ type: "client_tool_call", toolCallId: string, name: string, args: Record<string, unknown>, turnMessages: ToolLoopMessage[] }`
    - `{ type: "error", message: string }`

- [x] **Step 1: Write the failing `resolveAgentHistory` test**

In `apps/web/src/lib/chat-agent-request.test.ts`:
- Given DB messages `[{role:"user",content:"Q1"},{role:"assistant",content:"A1"},{role:"user",content:"Q2"}]`:
  - `isResume: false` -> `history` has first 2 messages, `userMessage: "Q2"`.
  - `isResume: true` -> `history` has all 3 messages, `userMessage: undefined`.

- [x] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test apps/web/src/lib/chat-agent-request.test.ts`
Expected: FAIL (`chat-agent-request.ts` not found).

- [x] **Step 3: Implement `chat-agent-request.ts` and update `/api/chat/route.ts`**

- When `clientKind === "desktop"`:
  1. Parse `resume` (if present, `turnMessages = parseToolLoopMessages(resume.turnMessages)`, returning HTTP 400 `{ error: "invalid resume" }` on `Error`). On resume, require `conversationId`, skip creating conversation and skip inserting a user message; reuse the last user message ID in the conversation as `userMessageId` for the meta line.
  2. Remove the old `mayRequestChatExport` / `detectChatExportIntent` / `streamChatExportDraft` branch entirely.
  3. In the stream, iterate `streamWorkspaceAgent({ model: createChatModel(config, true), history, userMessage, turnMessages, searchKnowledge, signal: abort.signal })`:
     - `searchKnowledge(query)`: call `searchDocumentVectors(client, query, user.tenantId, config, permittedDocumentIds)`, return `{ context: chunks.map((d,i) => \`[资料${i+1}] ${d.pageContent}\`).join("\n\n") || "未找到相关内容", citations: toCitations-like mapping }`. (Export `toCitations` from `rag.ts` or map `Document` metadata inline.)
     - `delta` / `tool_step` / `client_tool_call`: forward as NDJSON lines; stop reading after `client_tool_call`.
     - `done`: save `{ conversation_id: finalConvId, role: "assistant", content: event.content, citations: event.citations }` (update `replacementMessageId` when editing, insert otherwise).
- When `clientKind !== "desktop"`: keep existing `streamRagAnswer` path untouched.
- Grep for `detectChatExportIntent` / `mayRequestChatExport` / `streamChatExportDraft` across `apps/` and `packages/`; if unused, delete `packages/ai/src/export-intent.ts` and its export in `packages/ai/src/index.ts`.

- [x] **Step 4: Run tests and typecheck**

Run: `node --import tsx --test apps/web/src/lib/chat-agent-request.test.ts && pnpm --filter @kqa/web typecheck`
Expected: PASS.

- [x] **Step 5: Commit (only if requested by user)**

```bash
git add apps/web/src/app/api/chat/route.ts apps/web/src/lib/chat-agent-request.ts apps/web/src/lib/chat-agent-request.test.ts packages/ai/src
git commit -m "feat(web): run workspace tool agent for desktop chat"
```

---

### Task 4: Frontend Stream Events & Client Tool Executor

**Files:**
- Modify: `apps/web/src/lib/chat-stream.ts`
- Create: `apps/web/src/lib/chat-workspace-tools.ts`
- Test: `apps/web/src/lib/chat-workspace-tools.test.ts`
- Test: `apps/web/src/lib/chat-stream.test.ts`

**Interfaces:**
- Consumes: `DesktopBridge` (`apps/web/src/types/desktop.d.ts`), `ExportableMessage` & `buildExportSnapshot` / `buildDraftExportSnapshot` / `exportChatWithWorkspace` (`apps/web/src/lib/chat-export.ts`), `ToolLoopMessage` & `ClientToolName` (`@kqa/ai`).
- Produces:
  - `interface ClientToolCallEvent { toolCallId: string; name: ClientToolName; args: Record<string, unknown>; turnMessages: ToolLoopMessage[] }`
  - `interface ToolStepEvent { name: string; status: "running" | "done"; summary?: string }`
  - `readChatNdjsonStream(body, handlers)` adds optional `onToolStep?: (event: ToolStepEvent) => void` and `onClientToolCall?: (event: ClientToolCallEvent) => void`.
  - `isReadOnlyWorkspaceTool(name: string): name is "list_workspaces" | "open_workspace_location"`
  - `executeReadOnlyWorkspaceTool(bridge: DesktopBridge, call: ClientToolCallEvent): Promise<string>` — returns JSON string tool result; never throws (returns `{ ok: false, error }` JSON on invalid args or IPC failure).
  - `buildWorkspaceExportPayload(args: Record<string, unknown>, history: ExportableMessage[]): Omit<DesktopChatExportPayload, "workspaceId"> & { workspaceId: string }` — validates `format`, `fileName`, `title`, `scope`, `content` (required for `summary`), calls `buildDraftExportSnapshot` or `buildExportSnapshot`.
  - `buildWorkspaceToolResult(call: ClientToolCallEvent, result: unknown): ToolLoopMessage` — returns `{ role: "tool", toolCallId, name, content: JSON.stringify(result).slice(0, 50_000) }`.
  - `buildCancelledToolResult(call: ClientToolCallEvent): ToolLoopMessage` — returns `{ ok: false, cancelled: true, error: "用户取消了操作" }` via `buildWorkspaceToolResult`.

- [x] **Step 1: Write the failing executor & stream parser tests**

In `apps/web/src/lib/chat-workspace-tools.test.ts`:
- Mock `bridge` (`list`, `open`, `openChatExports`, `openChatExportFile`):
  - `list_workspaces` returns JSON array of workspaces.
  - `open_workspace_location` with `{ workspaceId: "w1", target: "chat-exports", fileName: "指引.docx" }` calls `openChatExportFile("w1", "指引.docx")`; with `fileName: "../escape"` returns `{ ok: false }` without calling IPC.
  - Bridge rejection resolves to `{ ok: false, error: string }` rather than rejecting.
- `buildWorkspaceExportPayload`: `scope: "summary"` without `content` throws; with `content: "# 指引"` and empty `history` returns 1 assistant message titled from `title`; `scope: "conversation"` maps `history` messages; unknown `format: "exe"` throws.
- `buildCancelledToolResult` produces valid JSON with `cancelled: true` and length < 50,000.
In `apps/web/src/lib/chat-stream.test.ts`:
- Feed an NDJSON `ReadableStream` with `tool_step` and `client_tool_call` lines (including two JSON lines coalesced in one chunk) and assert both handlers fire with parsed values.

- [x] **Step 2: Run tests to verify they fail**

Run: `node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts apps/web/src/lib/chat-stream.test.ts`
Expected: FAIL (`chat-workspace-tools.ts` missing / handlers not called).

- [x] **Step 3: Implement parser events and `chat-workspace-tools.ts`**

- Add the two optional handlers and `event.type === "tool_step"` / `"client_tool_call"` branches in `chat-stream.ts`.
- Implement `chat-workspace-tools.ts` with runtime arg checks (`typeof === "string"`, non-empty `workspaceId`, `path.basename(fileName) === fileName` for `open_workspace_location`, format allowlist `["docx","pdf","md","txt","html","xlsx"]`). Use `buildExportSnapshot(history, { scope: "conversation", includeCitations })` and `buildDraftExportSnapshot(content, history, { includeCitations, fallbackTitle: title })`.

- [x] **Step 4: Run tests to verify they pass**

Run: `node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts apps/web/src/lib/chat-stream.test.ts && pnpm --filter @kqa/web typecheck`
Expected: PASS.

- [x] **Step 5: Commit (only if requested by user)**

```bash
git add apps/web/src/lib/chat-stream.ts apps/web/src/lib/chat-stream.test.ts apps/web/src/lib/chat-workspace-tools.ts apps/web/src/lib/chat-workspace-tools.test.ts
git commit -m "feat(web): add client workspace tool executor and stream events"
```

---

### Task 5: Tool Steps & Confirmation Card UI + i18n

**Files:**
- Create: `apps/web/src/components/chat/chat-tool-steps.tsx`
- Create: `apps/web/src/components/chat/sync-documents-card.tsx`
- Modify: `apps/web/src/components/chat/export-chat-dialog.tsx`
- Modify: `packages/i18n/messages/zh.json`, `en.json`, `ja.json`
- Test: `apps/web/src/lib/chat-workspace-tools.test.ts`

**Interfaces:**
- Consumes: `ToolStepEvent` (`@/lib/chat-stream`), `ClientToolCallEvent` (`@/lib/chat-workspace-tools`), `Button`, `Card`/`div`, `Loader2`, `CheckCircle2`, `ChevronDown` from existing `@kqa/ui` + `lucide-react`.
- Produces:
  - `<ChatToolSteps steps: ToolStepEvent[] />` — compact collapsible list showing running spinner / done check + localized tool label + optional summary.
  - `<SyncDocumentsCard workspaceName?: string; documentCount?: number; syncing: boolean; onConfirm: () => void; onCancel: () => void />` — inline confirmation card for `sync_documents` (`documentCount` undefined means full knowledge-base sync).
  - `ExportChatDialog` accepts optional `onCancel?: () => void`, called when the dialog is dismissed without completing an export (not called after a successful export).
  - `getToolStepLabelKey(name: string): string` in `chat-workspace-tools.ts` mapping tool names to i18n keys.

- [x] **Step 1: Write failing test for `getToolStepLabelKey`**

In `chat-workspace-tools.test.ts`: assert `getToolStepLabelKey("search_knowledge_base")` returns `"检索知识库"`, `list_workspaces` -> `"读取工作目录"`, `sync_documents` -> `"同步文档到本地"`, `export_workspace_document` -> `"保存文档到工作空间"`, `open_workspace_location` -> `"打开本地目录"`, and unknown names fall back to `"执行工具"`.

- [x] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts`
Expected: FAIL (`getToolStepLabelKey` not exported).

- [x] **Step 3: Implement UI components, `onCancel`, and i18n keys**

- Implement `getToolStepLabelKey` and run test to green.
- Build `ChatToolSteps` and `SyncDocumentsCard` (text buttons with visible labels, no icon-only buttons needed).
- Add `onCancel` to `ExportChatDialog`: wrap `onOpenChange` so closing while `!saved` invokes `onCancel?.()`.
- Add the 5 tool labels plus `"同步到本地"`, `"取消同步"`, `"将同步知识库全部就绪文档到工作目录："`, `"将同步选中的 {p0} 篇文档到工作目录："` to `zh.json`, `en.json`, `ja.json` (follow existing key style in those files).

- [x] **Step 4: Run tests, i18n check, and typecheck**

Run: `node --import tsx --test apps/web/src/lib/chat-workspace-tools.test.ts && pnpm test:i18n && pnpm --filter @kqa/web typecheck`
Expected: PASS.

- [x] **Step 5: Commit (only if requested by user)**

```bash
git add apps/web/src/components/chat apps/web/src/lib/chat-workspace-tools.ts apps/web/src/lib/chat-workspace-tools.test.ts packages/i18n/messages
git commit -m "feat(web): add chat tool steps and sync confirmation card"
```

---

### Task 6: Multi-Round Tool Orchestration in Chat Page & End-to-End Verification

**Files:**
- Modify: `apps/web/src/app/(main)/chat/page.tsx`

**Interfaces:**
- Consumes: `readChatNdjsonStream` (`onToolStep`, `onClientToolCall`), `executeReadOnlyWorkspaceTool`, `buildWorkspaceToolResult`, `buildCancelledToolResult`, `isReadOnlyWorkspaceTool`, `ClientToolCallEvent` (Task 4); `ChatToolSteps`, `SyncDocumentsCard`, `ExportChatDialog` with `onCancel` (Task 5); `resolveAgentHistory` resume contract (Task 3).
- Produces: `send()` in `chat/page.tsx` drives the pause/resume loop until the server stream finishes with no pending `client_tool_call`.

- [x] **Step 1: Extract the resumable chat request loop in `chat/page.tsx`**

Inside `send()` (only when `getDesktopBridge()` is present):
1. Extract a helper `runChatRequest(body: Record<string, unknown>)` that performs `fetch("/api/chat")`, runs `readChatNdjsonStream`, accumulates `liveAnswer` and `toolSteps`, and returns the first captured `client_tool_call` event (or `null`).
2. Loop starting from `body = { conversationId: requestConversationId, message, editMessageId, client: "desktop", documentIds: ... }`: while `runChatRequest(body)` returns a `pendingCall`, resolve it to a `ToolLoopMessage` (Step 2), append it to `pendingCall.turnMessages`, and set `body = { conversationId: resolvedConversationId, client: "desktop", resume: { turnMessages } }`.
3. After the loop (no `client_tool_call`), run the existing post-stream settlement logic (`invalidateQueries(["messages", resolvedConversationId])`, anchor, clear `pendingMessages`). Ensure `finally` always clears `streaming` on completion, abort, or error.

- [x] **Step 2: Wire read-only tools, confirmation cards, and tool-step display**

1. Render `<ChatToolSteps steps={toolSteps} />` above the live answer while streaming.
2. If `isReadOnlyWorkspaceTool(pendingCall.name)`: resolve with `buildWorkspaceToolResult(pendingCall, JSON.parse(await executeReadOnlyWorkspaceTool(bridge, pendingCall)))`.
3. If `pendingCall.name === "sync_documents"`: validate `workspaceId` against `await bridge.workspaces.list()`; render `<SyncDocumentsCard>` and await a Promise resolved by `onConfirm` / `onCancel`. On confirm, run `bridge.workspaces.sync(workspaceId, documentIds ? { documentIds } : undefined)` (subscribe to `onSyncProgress` to update the running label). On cancel or missing workspace, resolve with `buildCancelledToolResult(pendingCall)`.
4. If `pendingCall.name === "export_workspace_document"`: open `<ExportChatDialog>` with `initialFormat={args.format}`, `initialTitle={args.title}`, `initialScope={args.scope}`, `draft={args.content}`, `onCancel`. On success resolve with `{ ok: true, filePath, fileName }`; on dismiss without saving resolve with `buildCancelledToolResult(pendingCall)`.

- [x] **Step 3: Run static checks across the monorepo**

Run: `pnpm typecheck && pnpm lint && node --import tsx --test packages/ai/src/workspace-agent.test.ts apps/web/src/lib/chat-agent-request.test.ts apps/web/src/lib/chat-workspace-tools.test.ts apps/web/src/lib/chat-stream.test.ts && pnpm --filter @kqa/desktop test`
Expected: all PASS.

- [x] **Step 4: Manual verification in Electron**

Run `pnpm dev_desktop` and verify:
1. "把知识库里关于‘报销’的文档同步到本地，整理成一份指引 Word 存到工作空间，最后打开文件夹。" → search runs automatically, sync card appears, export dialog appears, folder opens, assistant summary + citations persist after reload.
2. Ask a follow-up "再把知识库全部同步一下" → full sync card confirms without deleting earlier synced files.
3. Reject the sync/export card → assistant acknowledges cancellation and input unlocks.
4. Open the web app in a normal browser (`localhost:3100`) → normal RAG Q&A works and no local tool events are emitted.

- [x] **Step 5: Commit (only if requested by user)**

```bash
git add apps/web/src/app/(main)/chat/page.tsx
git commit -m "feat(web): orchestrate workspace tool calls in desktop chat"
```

