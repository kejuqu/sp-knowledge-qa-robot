import type { DesktopChatExportFormat } from "../types/desktop";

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

/** Parse the chat NDJSON stream, handling meta and event lines coalesced in a single chunk. */
export async function readChatNdjsonStream(
  body: ReadableStream<Uint8Array>,
  handlers: {
    onMeta: (meta: ChatStreamMeta) => void;
    onDelta: (content: string) => void;
    onExportRequest: (event: ChatExportRequestEvent) => void;
    onExportDelta?: (content: string) => void;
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
          format?: DesktopChatExportFormat;
          title?: string;
          hasDraft?: boolean;
        };
        if (event.type === "error") {
          throw new Error(event.message || handlers.errorFallbackMessage || "发送失败，请稍后重试");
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
