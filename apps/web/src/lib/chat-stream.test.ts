import test from "node:test";
import assert from "node:assert/strict";
import {
  readChatNdjsonStream,
  type ChatStreamMeta,
  type ClientToolCallEvent,
  type ToolStepEvent,
} from "./chat-stream";

function ndjsonStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const noOpHandlers = {
  onMeta: (_meta: ChatStreamMeta) => {},
  onDelta: (_content: string) => {},
  onExportRequest: () => {},
};

test("readChatNdjsonStream parses coalesced tool_step and client_tool_call events", async () => {
  const toolStep = {
    type: "tool_step",
    name: "search_knowledge_base",
    status: "done",
    summary: "找到 2 条资料",
  };
  const clientToolCall = {
    type: "client_tool_call",
    toolCallId: "call-1",
    name: "list_workspaces",
    args: {},
    turnMessages: [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "search-1", name: "search_knowledge_base", args: { query: "报销" } }],
      },
      {
        role: "tool",
        toolCallId: "search-1",
        name: "search_knowledge_base",
        content: '{"items":[]}',
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call-1", name: "list_workspaces", args: {} }],
      },
    ],
  };
  const body = ndjsonStream([
    `${JSON.stringify({ conversationId: "c1", userMessageId: "m1" })}\n`,
    `${JSON.stringify(toolStep)}\n${JSON.stringify(clientToolCall)}\n`,
  ]);
  const toolSteps: ToolStepEvent[] = [];
  const clientToolCalls: ClientToolCallEvent[] = [];
  let meta: ChatStreamMeta | undefined;

  await readChatNdjsonStream(body, {
    ...noOpHandlers,
    onMeta: (event) => {
      meta = event;
    },
    onToolStep: (event) => toolSteps.push(event),
    onClientToolCall: (event) => clientToolCalls.push(event),
  });

  assert.deepEqual(meta, { conversationId: "c1", userMessageId: "m1" });
  assert.deepEqual(toolSteps, [
    { name: "search_knowledge_base", status: "done", summary: "找到 2 条资料" },
  ]);
  assert.deepEqual(clientToolCalls, [
    {
      toolCallId: "call-1",
      name: "list_workspaces",
      args: {},
      turnMessages: clientToolCall.turnMessages,
    },
  ]);
});

test("readChatNdjsonStream accepts email tool names inside client_tool_call turnMessages", async () => {
  const clientToolCall = {
    type: "client_tool_call",
    toolCallId: "call-2",
    name: "send_conversation_summary",
    args: { toEmail: "jakequc1@example.com", subject: "s", content: "c", direct: true },
    turnMessages: [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "find-1", name: "find_team_user", args: { query: "jakequc1" } }],
      },
      {
        role: "tool",
        toolCallId: "find-1",
        name: "find_team_user",
        content: '[{"name":"jakequc1","email":"jakequc1@example.com"}]',
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-2",
            name: "send_conversation_summary",
            args: { toEmail: "jakequc1@example.com", subject: "s", content: "c", direct: true },
          },
        ],
      },
    ],
  };
  const body = ndjsonStream([
    `${JSON.stringify({ conversationId: "c1", userMessageId: "m1" })}\n` +
      `${JSON.stringify(clientToolCall)}\n`,
  ]);
  const clientToolCalls: ClientToolCallEvent[] = [];

  await readChatNdjsonStream(body, {
    ...noOpHandlers,
    onClientToolCall: (event) => clientToolCalls.push(event),
  });

  assert.deepEqual(clientToolCalls, [
    {
      toolCallId: "call-2",
      name: "send_conversation_summary",
      args: { toEmail: "jakequc1@example.com", subject: "s", content: "c", direct: true },
      turnMessages: clientToolCall.turnMessages,
    },
  ]);
});

test("readChatNdjsonStream rejects malformed client_tool_call turnMessages", async () => {
  const malformedValues = [
    { messages: [] },
    "not-an-array",
    null,
    [{ role: "assistant", content: "", toolCalls: "invalid" }],
    [{ role: "tool", toolCallId: "call-1", name: "list_workspaces" }],
    [{ role: "tool", toolCallId: "call-1", name: "delete_everything", content: "{}" }],
  ];

  for (const turnMessages of malformedValues) {
    let handlerCalls = 0;
    const body = ndjsonStream([
      `${JSON.stringify({ conversationId: "c1", userMessageId: "m1" })}\n` +
        `${JSON.stringify({
          type: "client_tool_call",
          toolCallId: "call-1",
          name: "list_workspaces",
          args: {},
          turnMessages,
        })}\n`,
    ]);

    await assert.rejects(
      readChatNdjsonStream(body, {
        ...noOpHandlers,
        onClientToolCall: () => {
          handlerCalls += 1;
        },
      }),
      /turnMessages/,
    );
    assert.equal(handlerCalls, 0);
  }
});

test("readChatNdjsonStream 透传结构化错误事件的 code 与 title", async () => {
  const body = ndjsonStream([
    `${JSON.stringify({ conversationId: "c1", userMessageId: "m1" })}\n` +
      `${JSON.stringify({
        type: "error",
        code: "LLM_API_ERROR",
        title: "LLM API Error",
        message: "500 Failed to parse tools",
      })}\n`,
  ]);

  await assert.rejects(
    readChatNdjsonStream(body, noOpHandlers),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "LLM API Error: 500 Failed to parse tools" &&
      (error as Error & { code?: string }).code === "LLM_API_ERROR",
  );
});

test("readChatNdjsonStream 无 code 的错误事件保持原样", async () => {
  const body = ndjsonStream([
    `${JSON.stringify({ conversationId: "c1", userMessageId: "m1" })}\n` +
      `${JSON.stringify({ type: "error", message: "生成失败" })}\n`,
  ]);

  await assert.rejects(readChatNdjsonStream(body, noOpHandlers), /生成失败/);
});

test("readChatNdjsonStream keeps tool events optional for existing consumers", async () => {
  const body = ndjsonStream([
    `${JSON.stringify({ conversationId: null, userMessageId: null })}\n` +
      `${JSON.stringify({ type: "tool_step", name: "list_workspaces", status: "running" })}\n` +
      `${JSON.stringify({ type: "delta", content: "完成" })}\n`,
  ]);
  const deltas: string[] = [];

  await readChatNdjsonStream(body, {
    ...noOpHandlers,
    onDelta: (content) => deltas.push(content),
  });

  assert.deepEqual(deltas, ["完成"]);
});
