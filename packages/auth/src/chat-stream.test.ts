import { describe, expect, it, vi } from "vitest";
import { readChatNdjsonStream } from "../../../apps/web/src/lib/chat-stream";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("readChatNdjsonStream", () => {
  it("parses export_request when meta and event arrive in one coalesced chunk", async () => {
    const onMeta = vi.fn();
    const onExportRequest = vi.fn();
    const onDelta = vi.fn();
    const payload =
      '{"conversationId":"conv-1","userMessageId":null,"exportOnly":true}\n' +
      '{"type":"export_request","format":"pdf","title":"考勤说明"}\n';

    await readChatNdjsonStream(streamFromChunks([payload]), {
      onMeta,
      onExportRequest,
      onDelta,
    });

    expect(onMeta).toHaveBeenCalledWith({
      conversationId: "conv-1",
      userMessageId: null,
      exportOnly: true,
    });
    expect(onExportRequest).toHaveBeenCalledWith({
      conversationId: "conv-1",
      format: "pdf",
      title: "考勤说明",
      hasDraft: false,
    });
    expect(onDelta).not.toHaveBeenCalled();
  });

  it("parses export_request split across chunk boundaries", async () => {
    const onExportRequest = vi.fn();
    await readChatNdjsonStream(
      streamFromChunks([
        '{"conversationId":"conv-1","userMessageId":null,"exportOnly":true}\n{"type":"export',
        '_request","format":"docx"}\n',
      ]),
      { onMeta: vi.fn(), onExportRequest, onDelta: vi.fn() },
    );
    expect(onExportRequest).toHaveBeenCalledWith({
      conversationId: "conv-1",
      format: "docx",
      title: undefined,
      hasDraft: false,
    });
  });

  it("emits the empty-conversation delta from an export-only response", async () => {
    const onDelta = vi.fn();
    const onExportRequest = vi.fn();
    await readChatNdjsonStream(
      streamFromChunks([
        '{"conversationId":null,"userMessageId":null,"exportOnly":true}\n{"type":"delta","content":"当前会话还没有可导出的内容。"}\n',
      ]),
      { onMeta: vi.fn(), onExportRequest, onDelta },
    );
    expect(onDelta).toHaveBeenCalledWith("当前会话还没有可导出的内容。");
    expect(onExportRequest).not.toHaveBeenCalled();
  });

  it("streams export_delta chunks and passes hasDraft on export_request", async () => {
    const onExportDelta = vi.fn();
    const onExportRequest = vi.fn();
    const payload =
      '{"conversationId":"conv-1","userMessageId":null,"exportOnly":true}\n' +
      '{"type":"export_delta","content":"# 考勤QA\\n\\n"}\n' +
      '{"type":"export_delta","content":"## Q1：考勤"}\n' +
      '{"type":"export_request","format":"pdf","title":"考勤QA","hasDraft":true}\n';

    await readChatNdjsonStream(streamFromChunks([payload.slice(0, 95), payload.slice(95)]), {
      onMeta: vi.fn(),
      onExportDelta,
      onExportRequest,
      onDelta: vi.fn(),
    });

    expect(onExportDelta.mock.calls.map((c) => c[0])).toEqual(["# 考勤QA\n\n", "## Q1：考勤"]);
    expect(onExportRequest).toHaveBeenCalledWith({
      conversationId: "conv-1",
      format: "pdf",
      title: "考勤QA",
      hasDraft: true,
    });
  });

  it("streams normal RAG deltas and throws on error events", async () => {
    const onDelta = vi.fn();
    await readChatNdjsonStream(
      streamFromChunks([
        '{"conversationId":"conv-1","userMessageId":"u-1"}\n{"type":"delta","content":"你好"}\n',
        '{"type":"delta","content":"，世界"}\n',
      ]),
      { onMeta: vi.fn(), onExportRequest: vi.fn(), onDelta },
    );
    expect(onDelta.mock.calls.map((c) => c[0])).toEqual(["你好", "，世界"]);

    await expect(
      readChatNdjsonStream(
        streamFromChunks([
          '{"conversationId":"conv-1","userMessageId":"u-1"}\n{"type":"error","message":"模型超时"}\n',
        ]),
        { onMeta: vi.fn(), onExportRequest: vi.fn(), onDelta: vi.fn(), errorFallbackMessage: "失败" },
      ),
    ).rejects.toThrow("模型超时");
  });
});
