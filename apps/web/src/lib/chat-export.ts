import type {
  DesktopChatExportMessage,
  DesktopChatExportPayload,
  DesktopChatExportResult,
  DesktopWorkspace,
} from "../types/desktop";

export type ExportScope = "conversation" | "answer";

export interface ExportableMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: Array<{
    documentId: string;
    filename: string;
    chunkIndex: number;
    content?: string;
    score?: number;
  }> | null;
}

const TITLE_MAX_LENGTH = 40;

function toExportMessage(
  message: ExportableMessage,
  includeCitations: boolean,
): DesktopChatExportMessage {
  const citations =
    includeCitations && message.citations?.length
      ? message.citations.map((c) => ({
          documentId: c.documentId,
          filename: c.filename,
          chunkIndex: c.chunkIndex,
          content: c.content ?? "",
          ...(typeof c.score === "number" ? { score: c.score } : {}),
        }))
      : null;
  return { role: message.role, content: message.content, citations };
}

function deriveTitle(messages: ExportableMessage[], fallback = "会话导出"): string {
  const firstQuestion = messages.find((m) => m.role === "user" && m.content.trim());
  const raw = (firstQuestion?.content || messages[0]?.content || fallback).replace(/\s+/g, " ").trim();
  return raw.slice(0, TITLE_MAX_LENGTH) || fallback;
}

export function buildExportSnapshot(
  messages: ExportableMessage[],
  options: { scope: ExportScope; targetMessageId?: string; includeCitations: boolean },
): { title: string; messages: DesktopChatExportMessage[] } {
  if (options.scope === "answer") {
    const targetIndex = messages.findIndex(
      (m) => m.id === options.targetMessageId && m.role === "assistant",
    );
    if (targetIndex < 0) return { title: "会话导出", messages: [] };
    const target = messages[targetIndex];
    const previous = messages[targetIndex - 1];
    const pair = previous?.role === "user" ? [previous, target] : [target];
    return {
      title: deriveTitle(pair),
      messages: pair.map((m) => toExportMessage(m, options.includeCitations)),
    };
  }

  return {
    title: deriveTitle(messages),
    messages: messages.map((m) => toExportMessage(m, options.includeCitations)),
  };
}

/** When no workspace is selected, prompt for a folder and immediately continue the export. */
export async function exportChatWithWorkspace(
  bridge: {
    pickWorkspace: () => Promise<DesktopWorkspace | null>;
    exportChat: (payload: DesktopChatExportPayload) => Promise<DesktopChatExportResult>;
  },
  payload: DesktopChatExportPayload,
): Promise<{
  cancelled: boolean;
  pickedWorkspace?: DesktopWorkspace;
  result?: DesktopChatExportResult;
}> {
  let workspaceId = payload.workspaceId;
  let pickedWorkspace: DesktopWorkspace | undefined;
  if (!workspaceId) {
    const picked = await bridge.pickWorkspace();
    if (!picked) return { cancelled: true };
    workspaceId = picked.id;
    pickedWorkspace = picked;
  }
  const result = await bridge.exportChat({ ...payload, workspaceId });
  return { cancelled: false, pickedWorkspace, result };
}
