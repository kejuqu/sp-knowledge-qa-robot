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
