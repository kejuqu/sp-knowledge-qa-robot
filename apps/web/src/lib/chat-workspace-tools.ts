import path from "path";
import type { ToolLoopMessage } from "@kqa/ai";
import type {
  DesktopBridge,
  DesktopChatExportFormat,
  DesktopChatExportPayload,
} from "../types/desktop";
import {
  buildDraftExportSnapshot,
  buildExportSnapshot,
  type ExportableMessage,
} from "./chat-export";
import type { ClientToolCallEvent } from "./chat-stream";

const EXPORT_FORMATS: readonly DesktopChatExportFormat[] = [
  "docx",
  "pdf",
  "md",
  "txt",
  "html",
  "xlsx",
];
const TOOL_RESULT_MAX_LENGTH = 50_000;
const SUMMARY_CONTENT_MAX_LENGTH = 30_000;
const EMAIL_ADDRESS_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} 必须是非空字符串`);
  }
  return value;
}

function errorResult(error: unknown): string {
  return JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}

export function getToolStepLabelKey(name: string): string {
  switch (name) {
    case "search_knowledge_base":
      return "检索知识库";
    case "list_workspaces":
      return "读取工作目录";
    case "sync_documents":
      return "同步文档到本地";
    case "export_workspace_document":
      return "保存文档到工作空间";
    case "open_workspace_location":
      return "打开本地目录";
    case "find_team_user":
      return "查找团队成员";
    case "send_conversation_summary":
      return "发送总结邮件";
    default:
      return "执行工具";
  }
}

export function isReadOnlyWorkspaceTool(
  name: string,
): name is "list_workspaces" | "open_workspace_location" {
  return name === "list_workspaces" || name === "open_workspace_location";
}

export async function executeReadOnlyWorkspaceTool(
  bridge: DesktopBridge,
  call: ClientToolCallEvent,
): Promise<string> {
  try {
    if (!isReadOnlyWorkspaceTool(call.name)) {
      throw new Error(`不是只读工作空间工具：${call.name}`);
    }

    if (call.name === "list_workspaces") {
      if (Object.keys(call.args).length > 0) throw new Error("list_workspaces 不接受参数");
      return JSON.stringify(await bridge.workspaces.list());
    }

    const workspaceId = requireNonEmptyString(call.args.workspaceId, "workspaceId");
    const target = call.args.target;
    if (target !== "root" && target !== "knowledge-base" && target !== "chat-exports") {
      throw new Error("target 必须是 root、knowledge-base 或 chat-exports");
    }

    const rawFileName = call.args.fileName;
    const fileName =
      rawFileName === undefined ? undefined : requireNonEmptyString(rawFileName, "fileName");
    if (
      fileName !== undefined &&
      (fileName === "." ||
        fileName === ".." ||
        /[\\/]/.test(fileName) ||
        path.basename(fileName) !== fileName)
    ) {
      throw new Error("fileName 不能包含路径");
    }

    if (target === "chat-exports") {
      return JSON.stringify(
        fileName !== undefined
          ? await bridge.workspaces.openChatExportFile(workspaceId, fileName)
          : await bridge.workspaces.openChatExports(workspaceId),
      );
    }
    return JSON.stringify(await bridge.workspaces.open(workspaceId, target));
  } catch (error) {
    return errorResult(error);
  }
}

export function buildWorkspaceExportPayload(
  args: Record<string, unknown>,
  history: ExportableMessage[],
): Omit<DesktopChatExportPayload, "workspaceId"> & { workspaceId: string } {
  const workspaceId = requireNonEmptyString(args.workspaceId, "workspaceId");
  const format = requireNonEmptyString(args.format, "format");
  if (!EXPORT_FORMATS.includes(format as DesktopChatExportFormat)) {
    throw new Error(`不支持的导出格式：${format}`);
  }
  const fileName = requireNonEmptyString(args.fileName, "fileName");
  const title = requireNonEmptyString(args.title, "title");
  if (args.scope !== "conversation" && args.scope !== "summary") {
    throw new Error("scope 必须是 conversation 或 summary");
  }
  if (args.includeCitations !== undefined && typeof args.includeCitations !== "boolean") {
    throw new Error("includeCitations 必须是布尔值");
  }
  if (args.content !== undefined && typeof args.content !== "string") {
    throw new Error("content 必须是字符串");
  }
  const includeCitations = args.includeCitations ?? true;

  let snapshot: { title: string; messages: DesktopChatExportPayload["messages"] };
  if (args.scope === "summary") {
    const content = requireNonEmptyString(args.content, "content");
    if (content.length > SUMMARY_CONTENT_MAX_LENGTH) {
      throw new Error(`content 不能超过 ${SUMMARY_CONTENT_MAX_LENGTH} 字符`);
    }
    snapshot = buildDraftExportSnapshot(content, history, {
      includeCitations,
      fallbackTitle: title,
    });
  } else {
    snapshot = buildExportSnapshot(history, { scope: "conversation", includeCitations });
  }

  return {
    workspaceId,
    format: format as DesktopChatExportFormat,
    fileName,
    title,
    messages: snapshot.messages,
    includeCitations,
  };
}

export function buildWorkspaceToolResult(
  call: ClientToolCallEvent,
  result: unknown,
): ToolLoopMessage {
  return {
    role: "tool",
    toolCallId: call.toolCallId,
    name: call.name,
    content: (JSON.stringify(result) ?? "null").slice(0, TOOL_RESULT_MAX_LENGTH),
  };
}

export function buildCancelledToolResult(call: ClientToolCallEvent): ToolLoopMessage {
  return buildWorkspaceToolResult(call, {
    ok: false,
    cancelled: true,
    error: "用户取消了操作",
  });
}

/** 否定直发的表述：出现则即使命中关键词也不算直发指令。 */
const DIRECT_SEND_NEGATION = /(不要|别|不用|无需|先别).{0,6}直接/;

/** 仅当用户原话包含明确直发表述时，才允许跳过确认弹窗（防模型误读语气）。 */
export const DIRECT_SEND_KEYWORDS = [
  "直接发送",
  "直接发",
  "不用确认",
  "无需确认",
  "不用弹窗",
] as const;

export function isExplicitDirectSendTrigger(message: string): boolean {
  if (DIRECT_SEND_NEGATION.test(message)) return false;
  // "直接"与发送类动词之间可能隔着"通过邮箱"等状语（如"直接通过邮箱发送给 xxx"）
  if (/直接.{0,8}(发送|发给|发到|发至|发邮件|发邮箱)/.test(message)) return true;
  return DIRECT_SEND_KEYWORDS.some((keyword) => message.includes(keyword));
}

export interface SendSummaryEmailDraft {
  toName?: string;
  toEmail?: string;
  subject: string;
  content: string;
}

/**
 * 执行 send_conversation_summary 客户端工具：默认弹确认框（可编辑），
 * 用户明示直发（direct + 原话关键词 + 已有合法收件人）才跳过弹窗。
 * 幂等键 conversationId:toolCallId 由服务端唯一约束兜底。
 */
export async function resolveSendSummaryEmailCall(
  call: ClientToolCallEvent,
  deps: {
    conversationId: string;
    triggerMessage: string;
    confirm: (
      draft: SendSummaryEmailDraft,
    ) => Promise<{ to: string; subject: string; content: string } | null>;
    send: (input: {
      idempotencyKey: string;
      to: string;
      subject: string;
      text: string;
    }) => Promise<{ ok: boolean; status?: string; messageId?: string; error?: string }>;
  },
): Promise<string> {
  try {
    if (call.name !== "send_conversation_summary") {
      throw new Error(`不是发送总结邮件工具：${call.name}`);
    }
    const subject = requireNonEmptyString(call.args.subject, "subject");
    const content = requireNonEmptyString(call.args.content, "content");
    if (content.length > 30_000) throw new Error("content 不能超过 30000 字符");
    const toName =
      call.args.toName === undefined
        ? undefined
        : requireNonEmptyString(call.args.toName, "toName");
    const toEmail =
      call.args.toEmail === undefined
        ? undefined
        : requireNonEmptyString(call.args.toEmail, "toEmail");
    if (toEmail !== undefined && !EMAIL_ADDRESS_PATTERN.test(toEmail)) {
      throw new Error("toEmail 不是合法邮箱地址");
    }
    if (call.args.direct !== undefined && typeof call.args.direct !== "boolean") {
      throw new Error("direct 必须是布尔值");
    }

    const useDialog = !(
      call.args.direct === true &&
      isExplicitDirectSendTrigger(deps.triggerMessage) &&
      toEmail !== undefined
    );

    let to: string;
    let finalSubject = subject;
    let finalContent = content;
    if (useDialog) {
      const draft: SendSummaryEmailDraft = {
        subject,
        content,
        ...(toName !== undefined ? { toName } : {}),
        ...(toEmail !== undefined ? { toEmail } : {}),
      };
      const values = await deps.confirm(draft);
      if (values === null) {
        return JSON.stringify({ ok: false, cancelled: true });
      }
      if (!EMAIL_ADDRESS_PATTERN.test(values.to)) {
        throw new Error("收件人邮箱格式无效");
      }
      to = values.to;
      finalSubject = requireNonEmptyString(values.subject, "subject");
      finalContent = requireNonEmptyString(values.content, "content");
    } else {
      to = toEmail;
    }

    const response = await deps.send({
      idempotencyKey: `${deps.conversationId}:${call.toolCallId}`,
      to,
      subject: finalSubject,
      text: finalContent,
    });
    if (!response.ok) {
      return JSON.stringify({
        ok: false,
        status: response.status ?? "failed",
        error: response.error ?? "邮件发送失败",
      });
    }
    return JSON.stringify({
      ok: true,
      status: response.status ?? "queued",
      ...(response.messageId ? { messageId: response.messageId } : {}),
    });
  } catch (error) {
    return errorResult(error);
  }
}
