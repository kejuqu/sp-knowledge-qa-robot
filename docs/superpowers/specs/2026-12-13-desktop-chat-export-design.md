# 桌面端聊天内容导出到工作空间 — 设计文档

日期：2026-12-13
分支：`feat/add-write-something-into-desktop-workspace`

## 1. 背景与目标

企业知识问答助手已支持 Electron 桌面客户端（`apps/desktop`）与本地工作空间（`apps/web` 的 `/workspace` 页面）。目前工作空间仅支持将知识库原始文档同步到本地 `<workspace>/knowledge-base/`。

本次需求：
1. **仅桌面端显示「工作空间」入口**（现有代码已实现，需保持并验证）。
2. **通过聊天将当前会话内容写入工作空间**：支持自然语言指令与界面快捷入口，保存格式支持 **PDF / Word (docx) / Markdown / TXT / HTML / Excel (xlsx)**，**默认 Word (docx)**。

## 2. 已确认的产品决策

- **默认导出范围**：整个会话的问答记录（支持在确认界面切换为「仅当前这条回答」）。
- **落盘前确认**：聊天指令触发后先展示导出确认卡片，用户点击确认后才写入本地磁盘。
- **引用来源**：默认附带引用来源列表，确认卡片上提供开关供用户选择是否包含。
- **无工作目录时**：若用户尚未添加任何工作目录，确认导出时唤起系统目录选择器，添加后立即完成写入。

## 3. 非目标与边界

- 浏览器端不提供导出到本地工作空间的能力（入口仅桌面端可见）。
- 不改动现有知识库同步（`knowledge-base/`）的清单与清理逻辑；聊天导出文件放在独立子目录 `<workspace>/chat-exports/`。
- Excel 导出采用确定性解析（优先提取回答中的 Markdown 表格，无表格时导出问答轮次表），不额外调用模型做非结构化表格猜测。
- 导出不包含用于触发导出的那条指令消息本身，也不包含导出过程中生成的系统提示消息。

## 4. 总体架构

```text
[聊天输入 / 工具栏按钮 / 回答操作按钮]
        │
        ├─ 聊天指令：POST /api/chat 识别导出意图
        │     → 流中下发 { type: "export_request", format, title, excludeMessageId }
        │
        └─ 界面按钮：直接打开导出确认对话框（复用同一表单组件）
        │
        ▼
[ExportOptionsForm / ChatExportCard]
  - 格式：docx(默认) / pdf / md / txt / html / xlsx
  - 范围：整个会话(默认) / 当前这条回答
  - 附带引用来源：开关，默认开启
  - 目标工作目录：下拉选择（默认第一个/最近选中），无目录时引导添加
  - 文件名：默认取会话标题或首条问题，可编辑
        │ 确认
        ▼
[window.desktop.workspaces.exportChat(payload)]
        │ IPC: desktop:workspace:export-chat
        ▼
[Electron Main: chat-export-service]
  - 校验发送方、工作目录 ID、格式白名单、消息条数与体积上限
  - Markdown 解析 → 生成目标格式二进制/文本
  - 原子写入 <workspace>/chat-exports/<safe-name>.<ext>
  - 冲突处理：自动追加 -2, -3 ...
  - 返回 { ok: true, filePath, fileName }，前端提供「打开文件 / 打开目录」
```

## 5. 详细设计

### 5.1 聊天意图识别（Web 服务端）

- 位置：`apps/web/src/app/api/chat/route.ts`。
- **桌面端标识（实现者默认决策）**：`POST /api/chat` 请求体新增可选字段 `client?: "desktop"`，前端仅在 `getDesktopBridge()` 存在时传入。只有 `client === "desktop"` 时才启用导出意图识别，浏览器端完全不受影响。
- 策略：**关键词预筛 + 轻量结构化模型判定**，避免每次问答都增加一次 LLM 调用。
  - 预筛：消息包含「导出」「保存到工作空间」「写入工作空间」「存到工作空间」「export」等关键词时进入判定。
  - 判定：使用现有 `createChatModel(config, false).withStructuredOutput()`（与 `rag.ts` 中 `hasAnswer` 判定相同模式），输出 `{ wantsExport: boolean, format?: "docx"|"pdf"|"md"|"txt"|"html"|"xlsx", title?: string }`。
  - 提示词明确区分「把当前对话导出到工作空间」与「询问如何导出报表/文件」等知识库问题；后者判定为 `wantsExport: false` 并继续走原有 RAG 流程。
- **无落库导出分支（实现者默认决策）**：
  1. 在插入用户消息**之前**完成意图判定。若 `wantsExport === true`，校验 `conversationId` 归属（必须已存在且有消息，否则返回非落库的提示文本），不写入这条导出指令消息。
  2. 在 NDJSON 流中先发送元信息行 `{ conversationId, userMessageId: null, exportOnly: true }`，再发送 `{ type: "export_request", format, title }`，随后关闭流。
  3. 不调用 RAG、不创建空会话、不写入助手消息，因此不会在数据库留下孤立的导出指令，也不会把新会话标题污染为导出指令。
  4. 导出确认卡片为**客户端临时状态**：刷新或切换会话仅丢弃未确认的卡片，用户可随时通过工具栏按钮或重新输入指令再次唤起，无需数据库迁移。

### 5.2 前端交互与数据流（Web）

- **共享类型**：扩展 `apps/web/src/types/desktop.ts`（对齐 `apps/desktop` preload 导出类型），定义 `ChatExportFormat`、`ChatExportMessage`、`ChatExportPayload`、`ChatExportResult`。
- **消息快照**：导出卡片/对话框从 React Query 缓存 `["messages", conversationId]` 或 `/api/conversations/[id]/messages` 读取会话消息。由于导出指令未落库，快照直接取当前会话已有消息；「仅当前这条回答」范围取目标 assistant 消息及其上一条 user 问题作为标题上下文。
- **入口**：
  1. **聊天指令卡片**：流式解析器识别 `export_request` 事件后，在消息流底部渲染 `ChatExportCard`，展示识别出的格式、文件名与「确认导出」按钮；点击展开/弹出完整 `ExportOptionsForm`。
  2. **输入框工具栏**：在 `KnowledgeBaseSelector` 左侧新增「存入工作空间」图标按钮（`Save` 图标，`TooltipHint` + `aria-label`），仅 `isDesktop` 且当前会话有已完成问答时可用，点击打开 `ExportChatDialog`。
  3. **单条回答操作区**：在现有复制按钮旁新增「存入工作空间」图标按钮，打开同一对话框（默认仍为整个会话，用户可切换为当前回答）。
- **状态与反馈**：导出中按钮 loading；成功后卡片/对话框显示保存路径与「打开文件」「打开所在目录」按钮；失败显示错误原因并允许重试。

### 5.3 主进程文件生成与写入（Electron）

- 新增 `apps/desktop/src/main/chat-export-service.ts` 与 `apps/desktop/src/main/chat-export-formats.ts`，在 `workspace-ipc.ts` 中注册 `desktop:workspace:export-chat`。
- 新增纯 JS 依赖到 `apps/desktop`：
  - `marked`：Markdown → HTML / Token AST（供 Word、HTML、PDF、TXT 共用）。
  - `docx`：由 Token AST 构建标题、段落、加粗/斜体、有序/无序列表、GFM 表格、代码块、超链接，输出 `.docx` Buffer。
  - `exceljs`：提取 GFM 表格生成多 Sheet（表名取表格前标题或 `表格 N`）；无表格时生成「对话记录」Sheet（列：序号、角色、问题/回答、引用来源）。
- **PDF**：复用 Electron 原生能力，隐藏 `BrowserWindow`（`show: false`）加载带 A4 排版 CSS 的完整 HTML，调用 `webContents.printToPDF({ printBackground: true, pageSize: "A4" })`，完成后销毁窗口。原生支持中文与复杂表格，无需打包 CJK 字体。
- **HTML**：输出完整 HTML5 文档，内嵌基础排版样式与打印样式，代码块/表格美化，中文 UTF-8。
- **Markdown / TXT**：MD 直接写入原文；TXT 基于 `marked` Token 递归提取纯文本（列表保留缩进与序号，表格转为对齐文本）。
- **路径安全与原子写入**：
  - 复用 `knowledge-sync.ts` 中的文件名清洗规则（去除 `<>:"/\|?*` 与控制字符、去除前导点）。
  - 目标路径强制约束在 `path.join(workspace.path, "chat-exports")` 内。
  - 同名文件自动追加 `-2`、`-3` 等后缀，避免覆盖已有导出。
  - 写入采用临时文件 `.kqa-tmp` + `renameSync` 原子替换。
- **Payload 限制**：最多 500 条消息、单条内容 ≤ 100KB、总内容 ≤ 5MB；超出返回明确错误提示。

### 5.4 国际化

- 新增文案同步补充到 `packages/i18n/messages/zh.json`、`en.json`、`ja.json`，保持现有 key 生成与使用方式一致。

## 6. 测试与验证

- **桌面端单测（Vitest）**：
  - Markdown → docx/html/txt/xlsx 转换正确性（含中文、表格、代码块、引用列表）。
  - 文件名清洗、路径逃逸拦截、同名冲突重命名、原子写入。
  - IPC 参数校验与非法发送方拒绝。
  - PDF 生成通过 mock `BrowserWindow.webContents.printToPDF` 验证调用参数与窗口销毁。
- **Web 单测**：
  - 导出意图预筛与 NDJSON `export_request` 事件流（mock 模型结构化输出）。
  - 消息快照过滤（排除导出指令消息）。
- **手动验证**：`pnpm --filter @kqa/desktop dev` 启动桌面客户端，分别通过聊天指令和工具栏按钮导出 6 种格式，检查本地文件内容与打开功能。

## 7. 留给实现者的细节

- `marked` Token 到 `docx` 元素的样式细节（字号、间距、代码块底色、表格边框宽度）。
- `ExportOptionsForm` 在聊天流卡片与对话框中的具体布局微调（遵循 `@kqa/ui` 现有组件与暗色主题）。
