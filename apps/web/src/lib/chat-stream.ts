// 只导入类型：@kqa/ai 根入口会连带 pdf-parse 等 Node-only 模块，
// 本文件被客户端组件（chat/page.tsx）引用，任何值导入都会让 webpack 浏览器编译报 Can't resolve 'fs'。
import type { ClientToolName, ToolLoopMessage } from "@kqa/ai";
import type { DesktopChatExportFormat } from "../types/desktop";

export interface ClientToolCallEvent {
  toolCallId: string;
  name: ClientToolName;
  args: Record<string, unknown>;
  turnMessages: ToolLoopMessage[];
}

export interface ToolStepEvent {
  name: string;
  status: "running" | "done";
  summary?: string;
}

export interface ChatStreamMeta {
  conversationId: string | null;
  userMessageId: string | null;
  exportOnly?: boolean;
}

export interface ChatExportRequestEvent {
  conversationId: string | null;
  format: DesktopChatExportFormat;
  title?: string;
  hasDraft?: boolean;
}

// 工具名白名单。注意：@kqa/ai 的 exports 未暴露浏览器安全的子路径，无法直接引用其常量，
// 新增工具时必须手动同步（回归测试 readChatNdjsonStream accepts email tool names 会拦截漏配）。
const KNOWN_TOOL_NAMES = new Set<string>([
  "search_knowledge_base",
  "list_workspaces",
  "sync_documents",
  "export_workspace_document",
  "open_workspace_location",
  "find_team_user",
  "send_conversation_summary",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWorkspaceToolName(value: unknown): value is ClientToolName | "search_knowledge_base" {
  return typeof value === "string" && KNOWN_TOOL_NAMES.has(value);
}

function isToolLoopMessage(value: unknown): value is ToolLoopMessage {
  if (!isRecord(value)) return false;
  if (value.role === "assistant") {
    return (
      typeof value.content === "string" &&
      Array.isArray(value.toolCalls) &&
      value.toolCalls.every(
        (call) =>
          isRecord(call) &&
          typeof call.id === "string" &&
          isWorkspaceToolName(call.name) &&
          isRecord(call.args),
      )
    );
  }
  if (value.role === "tool") {
    return (
      typeof value.toolCallId === "string" &&
      isWorkspaceToolName(value.name) &&
      typeof value.content === "string"
    );
  }
  return false;
}

function parseClientToolTurnMessages(value: unknown): ToolLoopMessage[] {
  if (!Array.isArray(value) || !value.every(isToolLoopMessage)) {
    throw new Error("client_tool_call turnMessages 格式无效");
  }
  return value;
}

/** Parse the chat NDJSON stream, handling meta and event lines coalesced in a single chunk. */
export async function readChatNdjsonStream(
  body: ReadableStream<Uint8Array>,
  handlers: {
    onMeta: (meta: ChatStreamMeta) => void;
    onDelta: (content: string) => void;
    onExportRequest: (event: ChatExportRequestEvent) => void;
    onExportDelta?: (content: string) => void;
    onToolStep?: (event: ToolStepEvent) => void;
    onClientToolCall?: (event: ClientToolCallEvent) => void;
    errorFallbackMessage?: string;
  },
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let metaParsed = false;
  let currentConversationId: string | null = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
    } else {
      buffer += decoder.decode(value, { stream: true });
    }

    if (!metaParsed) {
      const idx = buffer.indexOf("\n");
      if (idx !== -1) {
        const meta = JSON.parse(buffer.slice(0, idx)) as ChatStreamMeta;
        buffer = buffer.slice(idx + 1);
        metaParsed = true;
        currentConversationId = meta.conversationId;
        handlers.onMeta(meta);
      } else if (done) {
        break;
      }
    }

    if (metaParsed) {
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line) as {
          type: string;
          content?: string;
          message?: string;
          code?: string;
          title?: string;
          format?: DesktopChatExportFormat;
          hasDraft?: boolean;
          name?: string;
          status?: "running" | "done";
          summary?: string;
          toolCallId?: string;
          args?: Record<string, unknown>;
          turnMessages?: unknown;
        };
        if (event.type === "error") {
          const message =
            event.message || handlers.errorFallbackMessage || "发送失败，请稍后重试";
          const error = new Error(event.title ? `${event.title}: ${message}` : message) as Error & {
            code?: string;
          };
          if (event.code) error.code = event.code;
          throw error;
        }
        if (event.type === "tool_step") {
          handlers.onToolStep?.({
            name: event.name ?? "",
            status: event.status ?? "running",
            ...(event.summary !== undefined ? { summary: event.summary } : {}),
          });
        }
        if (event.type === "client_tool_call") {
          const turnMessages = parseClientToolTurnMessages(event.turnMessages);
          handlers.onClientToolCall?.({
            toolCallId: event.toolCallId ?? "",
            name: event.name as ClientToolName,
            args: event.args ?? {},
            turnMessages,
          });
        }
        if (event.type === "export_delta") {
          handlers.onExportDelta?.(event.content ?? "");
        }
        if (event.type === "export_request") {
          handlers.onExportRequest({
            conversationId: currentConversationId,
            format: event.format ?? "docx",
            title: event.title,
            hasDraft: event.hasDraft === true,
          });
        }
        if (event.type === "delta") {
          handlers.onDelta(event.content ?? "");
        }
      }
    }

    if (done) break;
  }
}
