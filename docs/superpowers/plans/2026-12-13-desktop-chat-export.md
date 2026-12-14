# Desktop Chat Export to Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable desktop users to export the current chat conversation (or a single answer) to their local workspace as Word (default), PDF, Markdown, TXT, HTML, or Excel, via natural-language chat commands or toolbar/message buttons with a pre-write confirmation card.

**Architecture:** Export intent is detected in `POST /api/chat` (gated by a `client: "desktop"` flag + keyword pre-filter + structured LLM check) before persisting the command message, returning an ephemeral `export_request` NDJSON event. The web client renders a shared confirmation form (inline card or dialog), snapshots conversation messages from React Query, and sends the payload over the sandboxed Electron preload bridge to the main process, which renders the selected format and atomically writes it to `<workspace>/chat-exports/`.

**Tech Stack:** Electron 45 (CommonJS `tsc`), TypeScript 5.8, `marked@^12.0.2` (CJS-compatible Markdown lexer), `docx@^9`, `exceljs@^4.4.0`, Electron `printToPDF`, Next.js 16, React 19, TanStack Query 5, Vitest 5.

**Spec:** `docs/superpowers/specs/2026-12-13-desktop-chat-export-design.md`

## Global Constraints

- Package manager: pnpm (`pnpm@11.0.9`); desktop main process compiles to CommonJS via `tsc -p tsconfig.build.json` (no bundler — all runtime packages must be in `apps/desktop/package.json` `dependencies`, and `marked` must stay on `^12.0.2` for CJS compatibility).
- Security defaults: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; preload uses `import type` only (no runtime local imports); every IPC handler must verify `isTrustedSender`.
- Output directory is `<workspace>/chat-exports/` (never inside `knowledge-base/`); filenames are sanitized and collisions get `-2`, `-3` suffixes (never overwrite).
- Default export format is `docx`; default scope is the entire conversation; `includeCitations` defaults to `true`.
- Export command messages are NOT persisted to the DB, do NOT trigger RAG, and do NOT create empty conversations.
- All icon-only buttons must use `TooltipHint` from `@kqa/ui/components/tooltip` and an `aria-label` (project `AGENTS.md`).
- Add new UI strings to `packages/i18n/messages/{zh,en,ja}.json` with matching `{pN}` params.
- Do not restart the VS Code extension after finishing.
- End git commit messages with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **False-positive export intent:** a desktop user asking "如何导出报表？" or a browser user sending `client` omitted must go through normal RAG, never receive an export card. (Task 4 test)
2. **Path traversal & overwrites:** `fileName: "../../etc/passwd"` or `con..docx` must resolve safely inside `<workspace>/chat-exports/`, and existing files must be renamed `-2`, `-3`. (Task 2 test)
3. **Payload abuse / giant pastes:** >500 messages, a single message >100KB, or total text >5MB must return a clear `{ ok: false, error }` without writing partial files. (Task 2 test)
4. **Empty or missing workspace:** exporting with no workspaces added must prompt the native directory picker and continue on selection; a deleted workspace directory must return an error instead of writing elsewhere. (Task 3 bridge + Task 5 UI)
5. **PDF window lifecycle & Chinese text:** `printToPDF` must render UTF-8 HTML offscreen (`show: false`) and always destroy the hidden `BrowserWindow`, even if PDF generation rejects. (Task 2 test)
6. **Stream settlement on `export_request`:** the optimistic user bubble for the export command must be cleared without waiting for a non-existent assistant reply or calling RAG invalidation loops. (Task 6 helper test)

---

### Task 1: Desktop Export Format Converters

**Files:**
- Create: `apps/desktop/src/main/chat-export-formats.ts`
- Test: `apps/desktop/src/main/chat-export-formats.test.ts`
- Modify: `apps/desktop/package.json` (add `dependencies`: `marked@^12.0.2`, `docx@^9.16.2`, `exceljs@^4.4.0`)

**Interfaces:**
- Produces:
  - `type ChatExportFormat = "docx" | "pdf" | "md" | "txt" | "html" | "xlsx"`
  - `interface ChatExportCitation { documentId: string; filename: string; chunkIndex: number; content: string; score?: number }`
  - `interface ChatExportMessage { role: "user" | "assistant"; content: string; citations?: ChatExportCitation[] | null }`
  - `interface ChatExportDocument { title: string; messages: ChatExportMessage[]; includeCitations: boolean; exportedAt: string }`
  - `buildMarkdown(doc: ChatExportDocument): string`
  - `buildPlainText(doc: ChatExportDocument): string`
  - `buildStandaloneHtml(doc: ChatExportDocument): string` (full HTML5 doc with inline A4/print CSS, escaped title, rendered Markdown body, optional citations list)
  - `buildDocx(doc: ChatExportDocument): Promise<Uint8Array>`
  - `buildXlsx(doc: ChatExportDocument): Promise<Uint8Array>`

- [ ] **Step 1: Install dependencies and write the failing converter tests**

Run `pnpm --filter @kqa/desktop add marked@^12.0.2 docx@^9.16.2 exceljs@^4.4.0`.
In `chat-export-formats.test.ts`, cover:
- Chinese heading, bold, bullet/numbered list, GFM table, and fenced code block in an assistant message: `buildStandaloneHtml` contains `<table>` and escaped text; `buildPlainText` strips `#`/`**` but keeps table cell text; `buildMarkdown` keeps original Markdown plus `## 引用来源` and filename when `includeCitations: true`, and omits citations when `false`.
- `buildDocx` resolves to bytes starting with ZIP magic `0x50 0x4b 0x03 0x04`.
- `buildXlsx`: message containing a GFM table produces a sheet with the table header row and cell values (read back via `new ExcelJS.Workbook().xlsx.load(bytes)`); message without tables produces a `对话记录` sheet with `角色` and `内容` columns.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/chat-export-formats.test.ts`
Expected: FAIL (module `chat-export-formats.ts` not found).

- [ ] **Step 3: Implement `chat-export-formats.ts`**

Use `marked.lexer()` once per assistant message to drive HTML, plain text, and docx:
- **DOCX:** map `heading` -> `HeadingLevel.HEADING_1..3`, `paragraph`/`text` -> `Paragraph` with inline bold/italic/link runs, `list` -> bullet/numbered paragraphs, `code` -> monospace shaded `Paragraph`, `table` -> `Table` with header row + borders. Prepend a `Title` paragraph and optional `引用来源` section.
- **XLSX:** collect GFM `table` tokens across assistant messages; if any exist, create one worksheet per table (title from nearest preceding heading or `表格 N`), else create `对话记录` sheet (`序号`, `角色`, `内容`, `引用来源`). Return `new Uint8Array(await workbook.xlsx.writeBuffer())`.
- **TXT / HTML / MD:** plain text via token walker; HTML wraps rendered `marked` body in a UTF-8 HTML5 shell with print CSS; MD concatenates turns with `## 问题` / `## 回答` (or `**问：**` / `**答：**`) and optional per-turn citations.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/chat-export-formats.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/package.json pnpm-lock.yaml apps/desktop/src/main/chat-export-formats.ts apps/desktop/src/main/chat-export-formats.test.ts
git commit -m "feat(desktop): add chat export format converters"
```

---

### Task 2: Desktop Chat Export Service & Offscreen PDF Renderer

**Files:**
- Create: `apps/desktop/src/main/chat-export-service.ts`
- Create: `apps/desktop/src/main/chat-export-pdf.ts`
- Test: `apps/desktop/src/main/chat-export-service.test.ts`

**Interfaces:**
- Consumes: `WorkspaceStore` (`store.list()`), `ChatExportDocument` & converters from Task 1.
- Produces:
  - `const MAX_EXPORT_MESSAGES = 500`, `const MAX_EXPORT_MESSAGE_CHARS = 100_000`, `const MAX_EXPORT_TOTAL_CHARS = 5_000_000`
  - `type ChatExportPayload = { workspaceId: string; format: ChatExportFormat; fileName: string; title: string; messages: ChatExportMessage[]; includeCitations: boolean }`
  - `type ChatExportResult = { ok: true; filePath: string; fileName: string } | { ok: false; error: string }`
  - `sanitizeExportFileName(raw: string): string`
  - `allocateExportPath(dir: string, baseName: string): string`
  - `validateChatExportPayload(payload: ChatExportPayload): string | null`
  - `createChatExportService(options: { store: WorkspaceStore; printPdf: (html: string) => Promise<Uint8Array>; now?: () => Date })` -> `{ exportChat(payload: ChatExportPayload): Promise<ChatExportResult>; openExportDir(workspaceId: string): Promise<{ ok: boolean; error?: string }> }`

- [ ] **Step 1: Write the failing service tests**

In `chat-export-service.test.ts` (using a temp directory via `fs.mkdtempSync`):
- `sanitizeExportFileName("../../etc/passwd")` -> `"passwd"`; `".."` / `""` -> fallback `"chat-export"`.
- Existing `report.docx` causes next export to write `report-2.docx` and `report-3.docx` without modifying `report.docx`.
- Writes go to `<workspace>/chat-exports/<name>.md`, never outside it.
- `validateChatExportPayload` rejects `messages.length > 500`, single content `> 100_000` chars, total `> 5_000_000` chars, unknown workspace ID, and unknown `format`.
- For `format: "pdf"`, mock `printPdf` returning `%PDF-1.4` bytes and assert it received HTML containing `<meta charset="utf-8">`; when `printPdf` rejects, result is `{ ok: false }` with no leftover `.kqa-tmp` file.
- In a `describe("printHtmlToPdf")` block mocking `electron`'s `BrowserWindow`: assert it is created with `show: false`, calls `webContents.printToPDF` with `{ printBackground: true, pageSize: "A4" }`, and calls `win.destroy()` both on success and when `printToPDF` rejects.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/chat-export-service.test.ts`
Expected: FAIL (`chat-export-service.ts` not found).

- [ ] **Step 3: Implement `chat-export-service.ts` and `chat-export-pdf.ts`**

- Service: validate payload, resolve workspace via `store.list().find(w => w.id === payload.workspaceId)`, create `<workspace.path>/chat-exports` recursively, allocate non-colliding path, render bytes (`md`/`txt`/`html` as UTF-8 `Buffer`, `docx`, `xlsx`, or `printPdf(html)`), write via `<target>.kqa-tmp` + `fs.renameSync` (cleaning up temp file in `catch`).
- PDF helper (`printHtmlToPdf(html: string): Promise<Uint8Array>`): create `new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false } })`, `await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))`, call `await win.webContents.printToPDF({ printBackground: true, pageSize: "A4" })`, wrap in `new Uint8Array(...)`, and `finally { if (!win.isDestroyed()) win.destroy(); }`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/chat-export-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/chat-export-service.ts apps/desktop/src/main/chat-export-pdf.ts apps/desktop/src/main/chat-export-service.test.ts
git commit -m "feat(desktop): add chat export file service and PDF renderer"
```

---

### Task 3: Export IPC Handler, Preload Bridge & Web Bridge Types

**Files:**
- Create: `apps/desktop/src/main/chat-export-ipc.ts`
- Test: `apps/desktop/src/main/chat-export-ipc.test.ts`
- Modify: `apps/desktop/src/main/index.ts` (register `registerChatExportIpc` next to `registerWorkspaceIpc` around line 258)
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/src/preload/preload-sandbox.test.ts`
- Modify: `apps/web/src/types/desktop.d.ts`

**Interfaces:**
- Consumes: `createChatExportService` from Task 2.
- Produces:
  - `registerChatExportIpc(options: { userDataDir: string; webAppUrl: string; getWindow: () => BrowserWindow | null; printPdf?: (html: string) => Promise<Uint8Array> }): void`
  - IPC channels: `desktop:workspace:export-chat` -> `(payload: ChatExportPayload) => Promise<ChatExportResult>`; `desktop:workspace:open-chat-exports` -> `(id: string) => Promise<{ ok: boolean; error?: string }>`
  - `window.desktop.workspaces.exportChat(payload: DesktopChatExportPayload): Promise<DesktopChatExportResult>`
  - `window.desktop.workspaces.openChatExports(id: string): Promise<{ ok: boolean; error?: string }>`

- [ ] **Step 1: Write the failing IPC & sandbox preload tests**

- In `chat-export-ipc.test.ts`: mock `electron` (`ipcMain.handle`, `shell.openPath`), capture handlers, and verify untrusted senders (wrong `sender` or disallowed URL) get `{ ok: false }` without calling the service; trusted senders receive `{ ok: true, fileName: "chat-export.docx" }`.
- In `preload-sandbox.test.ts`: assert the bridge exposes `workspaces.exportChat` and `workspaces.openChatExports` forwarding to the two channels without requiring local modules at runtime.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @kqa/desktop exec vitest run src/main/chat-export-ipc.test.ts src/preload/preload-sandbox.test.ts`
Expected: FAIL.

- [ ] **Step 3: Wire IPC, preload, main entry, and web types**

- `chat-export-ipc.ts`: reuse the same `isTrustedSender` pattern as `workspace-ipc.ts`, instantiate `createWorkspaceStore` + `createChatExportService` (defaulting `printPdf` to `printHtmlToPdf`).
- `preload/index.ts`: add the two methods using `ipcRenderer.invoke`; use `import type` for payload/result types. Also add `"chat-exports"` to the `open` target union if convenient, or expose `openChatExports`.
- `index.ts`: call `registerChatExportIpc({ userDataDir: app.getPath("userData"), webAppUrl, getWindow: () => mainWindow, printPdf: printHtmlToPdf })`.
- `apps/web/src/types/desktop.d.ts`: mirror `DesktopChatExportFormat`, `DesktopChatExportMessage`, `DesktopChatExportPayload`, `DesktopChatExportResult`, and add the two methods to `DesktopBridge["workspaces"]`.

- [ ] **Step 4: Run desktop tests and web typecheck**

Run: `pnpm --filter @kqa/desktop test && pnpm --filter @kqa/desktop typecheck && pnpm --filter @kqa/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/chat-export-ipc.ts apps/desktop/src/main/chat-export-ipc.test.ts apps/desktop/src/main/index.ts apps/desktop/src/preload/ apps/web/src/types/desktop.d.ts
git commit -m "feat(desktop): expose chat export over preload bridge"
```

---

### Task 4: Chat API Export Intent Detection

**Files:**
- Create: `apps/web/src/lib/chat-export-intent.ts`
- Modify: `apps/web/src/app/api/chat/route.ts`
- Test: `packages/auth/src/chat-export-route.test.ts` (follows existing `packages/auth/src/chat-route.test.ts` convention)

**Interfaces:**
- Consumes: `createChatModel(config, false)` from `@kqa/ai`.
- Produces:
  - `const CHAT_EXPORT_FORMATS = ["docx", "pdf", "md", "txt", "html", "xlsx"] as const`
  - `mayRequestChatExport(message: string): boolean` (case-insensitive match on `导出`, `保存到工作空间`, `写入工作空间`, `存到工作空间`, `export`, `save to workspace`)
  - `detectChatExportIntent(message: string, config: ModelConfig, signal?: AbortSignal): Promise<{ wantsExport: boolean; format: ChatExportFormat; title?: string }>`
  - `POST /api/chat` accepts optional `client?: "desktop"`; export NDJSON events: meta `{ conversationId, userMessageId: null, exportOnly: true }`, then `{ type: "export_request", format, title }`.

- [ ] **Step 1: Write the failing route & pre-filter tests**

In `packages/auth/src/chat-export-route.test.ts` (mocking `@/lib/chat-export-intent` alongside the existing `@/lib/tenant-user`, `@kqa/auth/next`, `@kqa/db` mocks):
- Browser request (`client` omitted) with `"把对话导出为 Word"`: `detectChatExportIntent` NOT called; falls through to `streamRagAnswer` and persists user + assistant messages.
- Desktop request (`client: "desktop"`) with `"如何导出报表？"` where intent returns `{ wantsExport: false }`: persists message and runs normal RAG.
- Desktop request (`client: "desktop"`, existing `conversationId`) with `"导出为PDF"` where intent returns `{ wantsExport: true, format: "pdf", title: "考勤说明" }`: does NOT insert into `messages`, does NOT call `streamRagAnswer`, emits meta with `exportOnly: true` + `export_request` with `format: "pdf"`, and closes the stream.
- Desktop request with export intent but empty/new conversation (`conversationId` omitted): returns a friendly non-persisted text delta `"当前会话还没有可导出的内容。"` without creating a conversation.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @kqa/auth exec vitest run src/chat-export-route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `chat-export-intent.ts` and hook into `route.ts`**

- `detectChatExportIntent`: use `createChatModel(config, false).withStructuredOutput({ title: "ChatExportIntent", type: "object", properties: { wantsExport: { type: "boolean" }, format: { type: "string", enum: [...CHAT_EXPORT_FORMATS] }, title: { type: "string" } }, required: ["wantsExport"], additionalProperties: false }, { method: "jsonMode", name: "chat_export_intent" })`. System prompt distinguishes exporting this chat to the local workspace from asking how to export a report/file; default `format` to `"docx"` when absent/invalid.
- In `route.ts`: after authenticating the user and validating `conversationId` ownership (existing check at lines 28-44), and before inserting/updating the user message (line 88), if `client === "desktop" && mayRequestChatExport(message)`:
  - Run `detectChatExportIntent`. On `wantsExport: true`: if `!convId`, enqueue meta + non-persisted delta and close; otherwise verify `convId` has at least one message, enqueue `{ conversationId: convId, userMessageId: null, exportOnly: true }\n` followed by `{ type: "export_request", format, title }\n`, and close without calling RAG.

- [ ] **Step 4: Run route tests to verify they pass**

Run: `pnpm --filter @kqa/auth test`
Expected: PASS (including existing `chat-route.test.ts`).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/chat-export-intent.ts apps/web/src/app/api/chat/route.ts packages/auth/src/chat-export-route.test.ts
git commit -m "feat(web): detect desktop chat export intent in chat route"
```

---

### Task 5: Export Confirmation Dialog & Inline Card UI

**Files:**
- Create: `apps/web/src/lib/chat-export.ts`
- Create: `apps/web/src/components/chat/export-chat-dialog.tsx`
- Create: `apps/web/src/components/chat/chat-export-card.tsx`
- Test: `packages/auth/src/chat-export-snapshot.test.ts`

**Interfaces:**
- Consumes: `DesktopBridge.workspaces` from Task 3; `Message` shape from `chat/page.tsx`.
- Produces:
  - `type ExportScope = "conversation" | "answer"`
  - `buildExportSnapshot(messages: Message[], options: { scope: ExportScope; targetMessageId?: string; includeCitations: boolean }): { title: string; messages: DesktopChatExportMessage[] }` — `"conversation"` takes all messages up to the end; `"answer"` takes the target assistant message plus its immediately preceding user question as context.
  - `ExportOptionsForm(props: { initialFormat?: DesktopChatExportFormat; initialFileName: string; initialAnswerId?: string; workspaces: DesktopWorkspace[]; exporting: boolean; onSubmit: (values: ExportFormValues) => void; onPickWorkspace: () => Promise<void> }): JSX.Element`
  - `ExportChatDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; conversationId: string | null; initialAnswerId?: string; initialFormat?: DesktopChatExportFormat; initialTitle?: string }): JSX.Element`
  - `ChatExportCard(props: { conversationId: string | null; format: DesktopChatExportFormat; title?: string; onOpenDialog: () => void; onDismiss: () => void }): JSX.Element`

- [ ] **Step 1: Write the failing snapshot helper test**

In `packages/auth/src/chat-export-snapshot.test.ts`, import `buildExportSnapshot` from `../../../apps/web/src/lib/chat-export`:
- `"conversation"` with 4 messages + `includeCitations: true` returns all 4 in order with citations preserved and title from first user message (truncated to 40 chars).
- `"answer"` targeting the second assistant message returns `[precedingUserMessage, targetAssistantMessage]`.
- `"answer"` targeting a missing ID throws or returns empty so UI disables submit.
- `includeCitations: false` strips `citations` from every snapshot message.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @kqa/auth exec vitest run src/chat-export-snapshot.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `chat-export.ts`, `ExportChatDialog`, and `ChatExportCard`**

- `ExportOptionsForm` uses `@kqa/ui` `Dialog`, `Select`, `Input`, `Button`, `Checkbox`/`Switch`, `Label`:
  - Format select (`docx` default, labeled `Word (.docx)`), scope select (`conversation` default / `answer` when `initialAnswerId` is set), citations checkbox (default checked), workspace select, filename input (extension auto-synced to format).
  - On submit: if `workspaces.length === 0`, call `onPickWorkspace()` (which calls `bridge.workspaces.pick()`) and use the picked workspace; otherwise call `bridge.workspaces.exportChat(...)` with the snapshot. Show inline error on `{ ok: false }`; on `{ ok: true }`, show the saved file name and full path, with an「打开导出目录」button calling `bridge.workspaces.openChatExports(workspaceId)`.
- `ChatExportCard`: compact card rendered in the message list showing detected format + title, with「确认导出」(opens `ExportChatDialog`) and「取消」(dismisses ephemeral card).

- [ ] **Step 4: Run snapshot test and web typecheck**

Run: `pnpm --filter @kqa/auth test && pnpm --filter @kqa/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/chat-export.ts apps/web/src/components/chat/export-chat-dialog.tsx apps/web/src/components/chat/chat-export-card.tsx packages/auth/src/chat-export-snapshot.test.ts
git commit -m "feat(web): add chat export confirmation dialog and card"
```

---

### Task 6: Chat Page Integration, i18n & End-to-End Verification

**Files:**
- Modify: `apps/web/src/app/(main)/chat/page.tsx`
- Modify: `packages/i18n/messages/zh.json`
- Modify: `packages/i18n/messages/en.json`
- Modify: `packages/i18n/messages/ja.json`
- Test: `packages/i18n/tests/i18n.test.ts`

**Interfaces:**
- Consumes: `ExportChatDialog`, `ChatExportCard`, `useIsDesktop`, `getDesktopBridge`.
- Produces: desktop toolbar button「存入工作空间」, per-assistant-message export button, and NDJSON `export_request` stream handling.

- [ ] **Step 1: Add i18n messages**

Add keys (via the project's hash-key convention) for: `存入工作空间`, `导出到工作空间`, `导出范围`, `整个会话`, `当前这条回答`, `附带引用来源`, `目标工作目录`, `文件名`, `保存格式`, `确认导出`, `正在导出…`, `导出成功`, `打开导出目录`, `导出失败，请重试`, `当前会话还没有可导出的内容。` to `zh.json`, `en.json`, and `ja.json`.

- [ ] **Step 2: Verify i18n catalog parity**

Run: `pnpm test:i18n`
Expected: PASS.

- [ ] **Step 3: Integrate into `chat/page.tsx`**

- In `send()` body, pass `client: getDesktopBridge() ? "desktop" : undefined`.
- Extend the NDJSON line parser: if `meta.exportOnly` is true, mark the request as export-only so the optimistic pending user bubble is removed in `finally` without expecting a persisted assistant message. On `{ type: "export_request", format, title }`, set `exportCard` state `{ conversationId: resolvedConversationId, format, title }` and clear the optimistic pending message so no dangling bubble remains.
- Render `<ChatExportCard>` below the message list when `exportCard` is set, opening `<ExportChatDialog>`.
- Add a `Save` icon button in `InputGroupAddon` (left of `KnowledgeBaseSelector`, inside `TooltipHint` with `aria-label`) visible only when `isDesktop && hasVisibleMessages`; opens `ExportChatDialog` for the active conversation.
- Pass `onExportAnswer?: (messageId: string) => void` into the message component; for assistant messages (`!isUser && message.id !== "live"`), render a `Save` icon button next to the copy button (wrapped in `TooltipHint` with `aria-label`) that opens `ExportChatDialog` with `initialAnswerId` set.
- Ensure switching conversations (`activeConversationId` change) clears any pending `exportCard`.

- [ ] **Step 4: Run full verification suite**

Run:
```bash
pnpm --filter @kqa/desktop test
pnpm --filter @kqa/auth test
pnpm test:i18n
pnpm typecheck
pnpm lint
```
Expected: all PASS.

- [ ] **Step 5: Manual desktop verification**

Run `pnpm dev_desktop` (with local web/auth running), verify:
- Sidebar shows「工作空间」in Electron and hides it in a regular browser.
- Chatting `"把当前对话导出为Word"` (with at least one prior Q&A) shows the confirmation card; confirming writes `<workspace>/chat-exports/<title>.docx`.
- Toolbar and message buttons export all 6 formats; PDF/Word display Chinese and tables correctly; citations toggle works; refreshing after a chat export command leaves no dangling user message in history.

- [ ] **Step 6: Commit**

```bash
git add "apps/web/src/app/(main)/chat/page.tsx" packages/i18n/messages/
git commit -m "feat(web): wire desktop chat export into chat page"
```
