import test from "node:test";
import assert from "node:assert/strict";
import { AIMessage, AIMessageChunk, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import {
  WORKSPACE_TOOL_DEFINITIONS,
  parseToolLoopMessages,
  toLangChainMessages,
  toOpenAIToolDefinitions,
  type ToolLoopMessage,
  type WorkspaceToolName,
} from "./workspace-tools.ts";
import {
  streamWorkspaceAgent,
  type ToolCallingModel,
  type WorkspaceAgentEvent,
} from "./workspace-agent.ts";
import { isLlmApiError } from "./errors.ts";
import type { RagCitation } from "./rag.ts";

class FakeToolModel implements ToolCallingModel {
  readonly calls: BaseMessage[][] = [];
  boundTools: unknown;

  constructor(private readonly responses: AIMessageChunk[][]) {}

  bindTools(tools: unknown) {
    this.boundTools = tools;
    return {
      stream: async (messages: BaseMessage[]): Promise<AsyncIterable<AIMessageChunk>> => {
        this.calls.push([...messages]);
        const chunks = this.responses.shift();
        if (!chunks) throw new Error("没有可用的模拟模型响应");
        return (async function* () {
          for (const chunk of chunks) yield chunk;
        })();
      },
    };
  }
}

function textChunk(content: string) {
  return new AIMessageChunk({ content });
}

function toolChunk(id: string, name: string, args: Record<string, unknown>) {
  return new AIMessageChunk({
    content: "",
    tool_calls: [{ id, name, args, type: "tool_call" }],
  });
}

async function collectEvents(generator: AsyncGenerator<WorkspaceAgentEvent>) {
  const events: WorkspaceAgentEvent[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

function definitionFor(name: WorkspaceToolName) {
  const definition = WORKSPACE_TOOL_DEFINITIONS.find((item) => item.name === name);
  assert.ok(definition, `缺少工具定义：${name}`);
  return definition.parameters as {
    required?: string[];
    properties: Record<
      string,
      {
        enum?: string[];
        maxLength?: number;
        maxItems?: number;
        items?: { type?: string };
      }
    >;
  };
}

const citation: RagCitation = {
  documentId: "doc-1",
  filename: "报销制度.pdf",
  chunkIndex: 2,
  content: "差旅发票应在报销时一并提交。",
  score: 0.91,
};

test("工作空间工具 schema 完整且限制导出格式、范围和正文长度", () => {
  assert.deepEqual(WORKSPACE_TOOL_DEFINITIONS.map((definition) => definition.name).sort(), [
    "export_workspace_document",
    "find_team_user",
    "list_workspaces",
    "open_workspace_location",
    "search_knowledge_base",
    "send_conversation_summary",
    "sync_documents",
  ]);

  const search = definitionFor("search_knowledge_base");
  assert.deepEqual(search.required, ["query"]);
  const sync = definitionFor("sync_documents");
  assert.deepEqual(sync.required, ["workspaceId"]);
  assert.equal(sync.properties.documentIds.maxItems, 100);
  assert.equal(sync.properties.documentIds.items?.type, "string");

  const exportDocument = definitionFor("export_workspace_document");
  assert.deepEqual(exportDocument.properties.format.enum, [
    "docx",
    "pdf",
    "md",
    "txt",
    "html",
    "xlsx",
  ]);
  assert.deepEqual(exportDocument.properties.scope.enum, ["conversation", "summary"]);
  assert.equal(exportDocument.properties.content.maxLength, 30000);
  assert.deepEqual(exportDocument.required, [
    "workspaceId",
    "format",
    "fileName",
    "title",
    "scope",
  ]);

  const openLocation = definitionFor("open_workspace_location");
  assert.deepEqual(openLocation.required, ["workspaceId", "target"]);
  assert.deepEqual(openLocation.properties.target.enum, ["root", "knowledge-base", "chat-exports"]);
});

test("bindTools 收到 OpenAI 协议的工具定义（type=function 且函数字段完整）", async () => {
  const model = new FakeToolModel([[textChunk("好的")]]);
  await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [],
      userMessage: "你好",
      searchKnowledge: async () => ({ context: "", citations: [] }),
    }),
  );

  const tools = model.boundTools as Array<{
    type: string;
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }>;
  assert.equal(tools.length, toOpenAIToolDefinitions().length);
  assert.equal(tools.length, WORKSPACE_TOOL_DEFINITIONS.length - 2, "默认绑定不含邮件工具");
  for (const tool of tools) {
    assert.equal(tool.type, "function");
    assert.ok(tool.function.name, "工具名不能为空");
    assert.ok(tool.function.description, "工具描述不能为空");
    assert.equal(tool.function.parameters.type, "object");
  }
  assert.deepEqual(
    tools.map((tool) => tool.function.name).sort(),
    [
      "export_workspace_document",
      "list_workspaces",
      "open_workspace_location",
      "search_knowledge_base",
      "sync_documents",
    ],
  );
});

test("新消息先自动检索并注入资料，即使模型不调用工具 done 也带引用", async () => {
  const model = new FakeToolModel([[textChunk("根据资料回答")]]);
  const queries: string[] = [];
  const events = await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [],
      userMessage: "调休情况有哪些？",
      searchKnowledge: async (query) => {
        queries.push(query);
        return { context: "调休资料", citations: [citation] };
      },
    }),
  );

  assert.deepEqual(queries, ["调休情况有哪些？"]);
  const firstCallMessages = model.calls[0];
  const human = firstCallMessages.find((message) => message instanceof HumanMessage);
  assert.ok(human, "应注入携带检索资料的用户消息");
  assert.match(String(human.content), /检索资料：/);
  assert.match(String(human.content), /调休资料/);
  const doneEvent = events.at(-1);
  if (doneEvent?.type !== "done") assert.fail("应以 done 事件结束");
  assert.deepEqual(doneEvent.citations, [citation], "自动检索的引用必须进入 done");
});

test("续跑（无新消息）不重复自动检索，仅从 turnMessages 恢复引用", async () => {
  const model = new FakeToolModel([[textChunk("完成")]]);
  const queries: string[] = [];
  const events = await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [{ role: "user", content: "调休情况有哪些？" }],
      turnMessages: [
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "list_workspaces", args: {} }],
        },
        { role: "tool", toolCallId: "c1", name: "list_workspaces", content: "[]" },
      ],
      searchKnowledge: async (query) => {
        queries.push(query);
        return { context: "", citations: [] };
      },
    }),
  );

  assert.deepEqual(queries, [], "续跑不应再发起检索");
  const human = model.calls[0].find((message) => message instanceof HumanMessage);
  assert.ok(human, "历史用户消息应保留");
  assert.doesNotMatch(String(human.content), /检索资料：/);
  assert.equal(events.at(-1)?.type, "done");
});

test("turnMessages 校验拒绝越权角色、未知工具、超长数组和工具结果", () => {
  const valid: ToolLoopMessage[] = [
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c1", name: "search_knowledge_base", args: { query: "报销" } }],
    },
    {
      role: "tool",
      toolCallId: "c1",
      name: "search_knowledge_base",
      content: '{"context":"报销资料","citations":[]}',
    },
  ];

  assert.throws(() => parseToolLoopMessages({}), Error);
  assert.throws(() => parseToolLoopMessages([{ role: "system", content: "越权" }]), Error);
  assert.throws(
    () =>
      parseToolLoopMessages([
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "bad", name: "delete_files", args: {} }],
        },
      ]),
    Error,
  );
  assert.throws(() => parseToolLoopMessages(Array.from({ length: 21 }, () => valid[1])), Error);
  assert.throws(() => parseToolLoopMessages([{ ...valid[1], content: "x".repeat(50_001) }]), Error);
  assert.deepEqual(parseToolLoopMessages(valid), valid);

  const messages = toLangChainMessages(parseToolLoopMessages(valid));
  assert.equal(messages.length, 2);
  assert.ok(messages[0] instanceof AIMessage);
  assert.ok(messages[1] instanceof ToolMessage);
  const assistant = messages[0] as AIMessage;
  const tool = messages[1] as ToolMessage;
  assert.equal(assistant.content, "");
  assert.equal(assistant.tool_calls?.[0]?.id, "c1");
  assert.equal(assistant.tool_calls?.[0]?.name, "search_knowledge_base");
  assert.deepEqual(assistant.tool_calls?.[0]?.args, { query: "报销" });
  assert.equal(tool.tool_call_id, "c1");
  assert.equal(tool.name, "search_knowledge_base");
  assert.equal(tool.content, valid[1].content);
});

test("turnMessages 校验拒绝孤立、错配、悬空和空的工具调用序列", () => {
  const assistant: ToolLoopMessage = {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c1", name: "search_knowledge_base", args: { query: "报销" } }],
  };
  const tool: ToolLoopMessage = {
    role: "tool",
    toolCallId: "c1",
    name: "search_knowledge_base",
    content: "{}",
  };
  const emptyAssistant: ToolLoopMessage = { role: "assistant", content: "", toolCalls: [] };
  const nextAssistant: ToolLoopMessage = {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c2", name: "list_workspaces", args: {} }],
  };
  const invalidSequences: ToolLoopMessage[][] = [
    [tool],
    [assistant, { ...tool, toolCallId: "other" } as ToolLoopMessage],
    [assistant, { ...tool, name: "list_workspaces" } as ToolLoopMessage],
    [assistant],
    [emptyAssistant],
    [assistant, nextAssistant],
    [assistant, tool, tool],
  ];

  for (const sequence of invalidSequences) {
    assert.throws(() => parseToolLoopMessages(sequence), Error);
  }

  const parallel: ToolLoopMessage[] = [
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "c1", name: "search_knowledge_base", args: { query: "报销" } },
        { id: "c2", name: "list_workspaces", args: {} },
      ],
    },
    { role: "tool", toolCallId: "c2", name: "list_workspaces", content: "[]" },
    { role: "tool", toolCallId: "c1", name: "search_knowledge_base", content: "{}" },
  ];
  assert.deepEqual(parseToolLoopMessages(parallel), parallel);
});

test("云端检索后暂停本地工具，并无状态续跑、保留去重引用", async () => {
  const initialModel = new FakeToolModel([
    [toolChunk("c1", "search_knowledge_base", { query: "报销" })],
    [toolChunk("c2", "list_workspaces", {})],
  ]);
  const queries: string[] = [];
  const searchKnowledge = async (query: string) => {
    queries.push(query);
    return {
      context: "[资料1] 差旅发票应在报销时一并提交。",
      citations: [citation, { ...citation }],
    };
  };

  const initialEvents = await collectEvents(
    streamWorkspaceAgent({
      model: initialModel,
      history: [{ role: "assistant", content: "我可以帮你整理资料。" }],
      userMessage: "整理报销资料并列出工作目录",
      searchKnowledge,
    }),
  );

  assert.deepEqual(queries, ["整理报销资料并列出工作目录", "报销"]);
  assert.deepEqual(
    initialEvents
      .filter((event) => event.type === "tool_step")
      .map((event) => (event.type === "tool_step" ? event.status : undefined)),
    ["running", "done"],
  );
  assert.ok(!initialEvents.some((event) => event.type === "done"));
  const clientEvent = initialEvents.find((event) => event.type === "client_tool_call");
  if (clientEvent?.type !== "client_tool_call") assert.fail("应下发本地工具调用");
  assert.equal(clientEvent.toolCallId, "c2");
  assert.equal(clientEvent.name, "list_workspaces");
  assert.deepEqual(clientEvent.args, {});
  assert.equal(initialEvents.at(-1), clientEvent);
  assert.deepEqual(
    clientEvent.turnMessages.map((message) => message.role),
    ["assistant", "tool", "assistant"],
  );
  assert.equal(clientEvent.turnMessages[0].role, "assistant");
  assert.equal(clientEvent.turnMessages[0].toolCalls[0]?.id, "c1");
  assert.equal(clientEvent.turnMessages[1].role, "tool");
  assert.equal(clientEvent.turnMessages[1].toolCallId, "c1");
  assert.equal(clientEvent.turnMessages[2].role, "assistant");
  assert.equal(clientEvent.turnMessages[2].toolCalls[0]?.id, "c2");

  const resumeModel = new FakeToolModel([[textChunk("已整理"), textChunk("完成")]]);
  const resumedEvents = await collectEvents(
    streamWorkspaceAgent({
      model: resumeModel,
      history: [
        { role: "assistant", content: "我可以帮你整理资料。" },
        { role: "user", content: "整理报销资料并列出工作目录" },
      ],
      turnMessages: [
        ...clientEvent.turnMessages,
        {
          role: "tool",
          toolCallId: "c2",
          name: "list_workspaces",
          content: "[]",
        },
      ],
      searchKnowledge,
    }),
  );

  assert.deepEqual(
    queries,
    ["整理报销资料并列出工作目录", "报销"],
    "续跑不应重复执行已完成的云端工具",
  );
  assert.deepEqual(
    resumedEvents.filter((event) => event.type === "delta"),
    [
      { type: "delta", content: "已整理" },
      { type: "delta", content: "完成" },
    ],
  );
  const doneEvent = resumedEvents.at(-1);
  if (doneEvent?.type !== "done") assert.fail("续跑应以 done 事件结束");
  assert.equal(doneEvent.content, "已整理完成");
  assert.deepEqual(doneEvent.citations, [citation]);
});

test("模型流调用失败向上抛出 LlmApiError，中止错误不包装", async () => {
  class FailingModel implements ToolCallingModel {
    bindTools(_tools: unknown) {
      return {
        stream: async (): Promise<AsyncIterable<AIMessageChunk>> => {
          throw new Error("500 provider exploded");
        },
      };
    }
  }
  await assert.rejects(
    collectEvents(
      streamWorkspaceAgent({
        model: new FailingModel(),
        history: [],
        userMessage: "你好",
        searchKnowledge: async () => ({ context: "", citations: [] }),
      }),
    ),
    (error: unknown) =>
      isLlmApiError(error) &&
      error.cause instanceof Error &&
      error.cause.message === "500 provider exploded",
  );

  class AbortingModel implements ToolCallingModel {
    bindTools(_tools: unknown) {
      return {
        stream: async (): Promise<AsyncIterable<AIMessageChunk>> => {
          const error = new Error("aborted");
          error.name = "AbortError";
          throw error;
        },
      };
    }
  }
  await assert.rejects(
    collectEvents(
      streamWorkspaceAgent({
        model: new AbortingModel(),
        history: [],
        userMessage: "你好",
        searchKnowledge: async () => ({ context: "", citations: [] }),
      }),
    ),
    (error: unknown) => !isLlmApiError(error) && error instanceof Error && error.name === "AbortError",
  );
});

test("缺失 query 或幻觉工具会回传错误 ToolMessage，且最多推理六轮", async (t) => {
  const cases = [
    { name: "search_knowledge_base", args: {}, errorPattern: /query|参数|错误/i },
    { name: "delete_files", args: {}, errorPattern: /未知|不支持|错误/i },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const model = new FakeToolModel(
        Array.from({ length: 6 }, () => [toolChunk("bad-call", testCase.name, testCase.args)]),
      );
      let searchCount = 0;
      const events = await collectEvents(
        streamWorkspaceAgent({
          model,
          history: [],
          userMessage: "执行操作",
          searchKnowledge: async () => {
            searchCount += 1;
            return { context: "", citations: [] };
          },
        }),
      );

      assert.equal(model.calls.length, 6);
      assert.equal(searchCount, 1, "仅首轮自动检索一次，模型自身不应再发起检索");
      assert.ok(!events.some((event) => event.type === "done"));
      const secondRoundMessages = model.calls[1];
      const errorMessage = secondRoundMessages.at(-1);
      assert.ok(errorMessage instanceof ToolMessage);
      assert.equal(errorMessage.tool_call_id, "bad-call");
      assert.match(String(errorMessage.content), testCase.errorPattern);
    });
  }
});

test("分片流式工具参数在拼接后正常执行", async () => {
  const model = new FakeToolModel([
    [
      new AIMessageChunk({
        content: "",
        tool_call_chunks: [
          {
            id: "stream-1",
            name: "search_knowledge_base",
            args: '{"que',
            index: 0,
            type: "tool_call_chunk",
          },
        ],
      }),
      new AIMessageChunk({
        content: "",
        tool_call_chunks: [{ args: 'ry":"报销"}', index: 0, type: "tool_call_chunk" }],
      }),
    ],
    [textChunk("检索完成")],
  ]);
  const queries: string[] = [];
  const events = await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [],
      userMessage: "检索报销",
      searchKnowledge: async (query) => {
        queries.push(query);
        return { context: "报销资料", citations: [citation] };
      },
    }),
  );

  assert.deepEqual(queries, ["检索报销", "报销"]);
  assert.equal(model.calls.length, 2);
  assert.deepEqual(events.at(-1), {
    type: "done",
    content: "检索完成",
    citations: [citation],
  });
});

test("malformed JSON 和非对象流式参数会生成匹配的错误 ToolMessage", async (t) => {
  for (const rawArgs of ["{not-json", '["报销"]']) {
    await t.test(rawArgs, async () => {
      const model = new FakeToolModel([
        [
          new AIMessageChunk({
            content: "",
            tool_call_chunks: [
              {
                id: "malformed-1",
                name: "search_knowledge_base",
                args: rawArgs,
                index: 0,
                type: "tool_call_chunk",
              },
            ],
          }),
        ],
        [textChunk("已纠正参数")],
      ]);
      let searchCount = 0;
      const events = await collectEvents(
        streamWorkspaceAgent({
          model,
          history: [],
          userMessage: "检索报销",
          searchKnowledge: async () => {
            searchCount += 1;
            return { context: "", citations: [] };
          },
        }),
      );

      assert.equal(model.calls.length, 2, "模型应收到错误结果并获得纠正机会");
      assert.equal(searchCount, 1, "仅首轮自动检索一次，模型自身不应再发起检索");
      const secondRoundMessages = model.calls[1];
      const assistant = secondRoundMessages.at(-2);
      const errorMessage = secondRoundMessages.at(-1);
      assert.ok(assistant instanceof AIMessage);
      assert.equal(assistant.tool_calls?.[0]?.id, "malformed-1");
      assert.equal(assistant.tool_calls?.[0]?.name, "search_knowledge_base");
      assert.ok(errorMessage instanceof ToolMessage);
      assert.equal(errorMessage.tool_call_id, "malformed-1");
      assert.equal(errorMessage.name, "search_knowledge_base");
      assert.match(String(errorMessage.content), /JSON|参数|格式/);
      assert.equal(events.at(-1)?.type, "done");
    });
  }
});

test("客户端工具参数在暂停前按 JSON Schema 校验", async (t) => {
  const validExportArgs = {
    workspaceId: "w1",
    format: "docx",
    fileName: "guide.docx",
    title: "报销指引",
    scope: "summary",
    content: "# 报销指引",
  };
  const cases: Array<{
    label: string;
    name: string;
    args: Record<string, unknown>;
    errorPattern: RegExp;
  }> = [
    {
      label: "缺少导出必填字段",
      name: "export_workspace_document",
      args: {},
      errorPattern: /workspaceId/,
    },
    {
      label: "导出字段类型错误",
      name: "export_workspace_document",
      args: { ...validExportArgs, workspaceId: 42 },
      errorPattern: /workspaceId/,
    },
    {
      label: "导出格式不在枚举中",
      name: "export_workspace_document",
      args: { ...validExportArgs, format: "exe" },
      errorPattern: /format/,
    },
    {
      label: "导出范围不在枚举中",
      name: "export_workspace_document",
      args: { ...validExportArgs, scope: "single" },
      errorPattern: /scope/,
    },
    {
      label: "整理稿正文超长",
      name: "export_workspace_document",
      args: { ...validExportArgs, content: "x".repeat(30_001) },
      errorPattern: /content|30000/,
    },
    {
      label: "同步文档数量超限",
      name: "sync_documents",
      args: {
        workspaceId: "w1",
        documentIds: Array.from({ length: 101 }, (_, index) => `doc-${index}`),
      },
      errorPattern: /documentIds|100/,
    },
    {
      label: "打开位置不在枚举中",
      name: "open_workspace_location",
      args: { workspaceId: "w1", target: "outside" },
      errorPattern: /target/,
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.label, async () => {
      const model = new FakeToolModel([
        [toolChunk("invalid-client", testCase.name, testCase.args)],
        [textChunk("已修正工具参数")],
      ]);
      const events = await collectEvents(
        streamWorkspaceAgent({
          model,
          history: [],
          userMessage: "执行本地操作",
          searchKnowledge: async () => ({ context: "", citations: [] }),
        }),
      );

      assert.equal(model.calls.length, 2, "无效客户端调用不应暂停流");
      assert.ok(!events.some((event) => event.type === "client_tool_call"));
      const errorMessage = model.calls[1].at(-1);
      assert.ok(errorMessage instanceof ToolMessage);
      assert.equal(errorMessage.tool_call_id, "invalid-client");
      assert.match(String(errorMessage.content), testCase.errorPattern);
      assert.equal(events.at(-1)?.type, "done");
    });
  }
});

test("并行调用先完成云端与校验结果，暂停时只保留一个待执行客户端调用", async () => {
  const initialModel = new FakeToolModel([
    [
      new AIMessageChunk({
        content: "",
        tool_calls: [
          { id: "c1", name: "list_workspaces", args: {}, type: "tool_call" },
          {
            id: "c2",
            name: "search_knowledge_base",
            args: { query: "报销" },
            type: "tool_call",
          },
          {
            id: "c3",
            name: "open_workspace_location",
            args: { workspaceId: "w1", target: "root" },
            type: "tool_call",
          },
        ],
      }),
    ],
  ]);
  const queries: string[] = [];
  const initialEvents = await collectEvents(
    streamWorkspaceAgent({
      model: initialModel,
      history: [],
      userMessage: "并行处理",
      searchKnowledge: async (query) => {
        queries.push(query);
        return { context: "报销资料", citations: [citation] };
      },
    }),
  );

  assert.deepEqual(queries, ["并行处理", "报销"]);
  const clientEvent = initialEvents.find((event) => event.type === "client_tool_call");
  if (clientEvent?.type !== "client_tool_call") assert.fail("应暂停第一个合法客户端调用");
  assert.equal(clientEvent.toolCallId, "c1");
  const completedToolResults = clientEvent.turnMessages.filter(
    (message) => message.role === "tool",
  );
  assert.deepEqual(completedToolResults.map((message) => message.toolCallId).sort(), ["c2", "c3"]);
  const parallelError = completedToolResults.find((message) => message.toolCallId === "c3");
  assert.match(parallelError?.content ?? "", /一次|一个|并行/);

  const resumeModel = new FakeToolModel([[textChunk("已完成")]]);
  const resumedEvents = await collectEvents(
    streamWorkspaceAgent({
      model: resumeModel,
      history: [{ role: "user", content: "并行处理" }],
      turnMessages: [
        ...clientEvent.turnMessages,
        {
          role: "tool",
          toolCallId: "c1",
          name: "list_workspaces",
          content: "[]",
        },
      ],
      searchKnowledge: async () => ({ context: "", citations: [] }),
    }),
  );

  const resumedMessages = resumeModel.calls[0];
  const toolCallIds = resumedMessages
    .filter((message): message is AIMessage => message instanceof AIMessage)
    .flatMap((message) => message.tool_calls ?? [])
    .map((call) => call.id)
    .sort();
  const toolResultIds = resumedMessages
    .filter((message): message is ToolMessage => message instanceof ToolMessage)
    .map((message) => message.tool_call_id)
    .sort();
  assert.deepEqual(toolResultIds, toolCallIds);
  assert.deepEqual(toolResultIds, ["c1", "c2", "c3"]);
  assert.equal(resumedEvents.at(-1)?.type, "done");
});

test("邮件工具默认不下发，includeEmailTools 开启后包含", () => {
  const defaultNames = toOpenAIToolDefinitions().map((definition) => definition.function.name);
  assert.ok(!defaultNames.includes("find_team_user" as WorkspaceToolName));
  assert.ok(!defaultNames.includes("send_conversation_summary" as WorkspaceToolName));

  const emailNames = toOpenAIToolDefinitions({ includeEmailTools: true }).map(
    (definition) => definition.function.name,
  );
  assert.ok(emailNames.includes("find_team_user" as WorkspaceToolName));
  assert.ok(emailNames.includes("send_conversation_summary" as WorkspaceToolName));
});

test("emailToolsEnabled 时系统消息包含强制工具调用规则（禁止 JSON 文本代替）", async () => {
  const model = new FakeToolModel([[textChunk("完成")]]);
  await collectEvents(
    streamWorkspaceAgent({
      model,
      emailToolsEnabled: true,
      history: [{ role: "user", content: "总结当前内容发送给张三" }],
      searchKnowledge: async () => ({ context: "", citations: [] }),
      findTeamUser: async () => [],
    }),
  );
  const firstCall = model.calls.at(0) ?? [];
  const systemMessage = firstCall.find((message) => message instanceof SystemMessage);
  assert.ok(systemMessage, "应存在系统消息");
  const content = String(systemMessage.content);
  assert.match(content, /禁止/, "规则必须明确禁止用文本代替工具调用");
  assert.match(content, /JSON/, "规则必须点名禁止输出 JSON 格式");
  assert.match(content, /find_team_user/, "规则必须包含工具调用流程");
});

test("未开启 emailToolsEnabled 时系统消息不含邮件规则", async () => {
  const model = new FakeToolModel([[textChunk("完成")]]);
  await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [{ role: "user", content: "总结当前内容发送给张三" }],
      searchKnowledge: async () => ({ context: "", citations: [] }),
    }),
  );
  const firstCall = model.calls.at(0) ?? [];
  const systemMessage = firstCall.find((message) => message instanceof SystemMessage);
  assert.ok(systemMessage, "应存在系统消息");
  assert.doesNotMatch(String(systemMessage.content), /find_team_user/);
});

test("历史与检索资料超长时裁剪 prompt：保留系统消息与最新用户消息", async () => {
  const long = "长".repeat(1000);
  const history = Array.from({ length: 12 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: long,
  }));
  const model = new FakeToolModel([[textChunk("完成")]]);
  await collectEvents(
    streamWorkspaceAgent({
      model,
      history,
      userMessage: "总结当前内容发送给张三",
      searchKnowledge: async () => ({ context: "资料".repeat(5000), citations: [] }),
      emailToolsEnabled: true,
      findTeamUser: async () => [],
    }),
  );
  const firstCall = model.calls.at(0) ?? [];
  assert.ok(firstCall[0] instanceof SystemMessage, "系统消息必须保留在首位");
  const totalChars = firstCall.reduce((sum, message) => sum + String(message.content).length, 0);
  assert.ok(totalChars <= 5200, `prompt 应裁剪到预算内，实际 ${totalChars} 字符`);
  const lastMessage = firstCall.at(-1);
  assert.ok(lastMessage instanceof HumanMessage, "最新的用户消息（含检索资料）必须保留");
  assert.match(String(lastMessage.content), /总结当前内容发送给张三/);
});

test("未开启 emailToolsEnabled 时模型绑定的工具不含邮件工具", async () => {
  const model = new FakeToolModel([[textChunk("完成")]]);
  await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [{ role: "user", content: "总结当前内容发送给张三" }],
      searchKnowledge: async () => ({ context: "", citations: [] }),
    }),
  );
  const bound = model.boundTools as Array<{ function: { name: string } }>;
  const names = bound.map((tool) => tool.function.name);
  assert.ok(!names.includes("find_team_user"));
  assert.ok(!names.includes("send_conversation_summary"));
});

test("emailToolsEnabled 时 find_team_user 在服务端执行并把结果喂回循环", async () => {
  const model = new FakeToolModel([
    [toolChunk("c1", "find_team_user", { query: "张三" })],
    [textChunk("已找到")],
  ]);
  const queries: string[] = [];
  const events = await collectEvents(
    streamWorkspaceAgent({
      model,
      emailToolsEnabled: true,
      history: [{ role: "user", content: "总结当前内容发送给张三" }],
      searchKnowledge: async () => ({ context: "", citations: [] }),
      findTeamUser: async (query) => {
        queries.push(query);
        return [{ id: "u1", name: "张三", email: "zhangsan@example.com" }];
      },
    }),
  );

  assert.deepEqual(queries, ["张三"]);
  const steps = events.filter((event) => event.type === "tool_step");
  assert.deepEqual(
    steps.map((step) => (step.type === "tool_step" ? `${step.name}:${step.status}` : "")),
    ["find_team_user:running", "find_team_user:done"],
  );
  assert.equal(steps.at(-1)?.type === "tool_step" ? steps.at(-1)?.summary : "", "匹配到 1 个用户");
  assert.equal(events.at(-1)?.type, "done");

  const lastMessages = model.calls.at(-1) ?? [];
  const toolMessage = lastMessages.find((message) => message instanceof ToolMessage);
  assert.ok(toolMessage, "查找结果应作为 tool 消息喂回模型");
  assert.match(String(toolMessage.content), /zhangsan@example\.com/);
});

test("未启用邮件功能时幻觉 find_team_user 返回错误且回调不执行", async () => {
  const model = new FakeToolModel([
    [toolChunk("c1", "find_team_user", { query: "张三" })],
    [textChunk("收到")],
  ]);
  let callbackCalled = false;
  const events = await collectEvents(
    streamWorkspaceAgent({
      model,
      // 未传 emailToolsEnabled：线上场景
      history: [{ role: "user", content: "hi" }],
      searchKnowledge: async () => ({ context: "", citations: [] }),
      findTeamUser: async () => {
        callbackCalled = true;
        return [];
      },
    }),
  );

  assert.equal(callbackCalled, false, "禁用时回调不能执行");
  assert.equal(events.some((event) => event.type === "client_tool_call"), false);
  const lastMessages = model.calls.at(-1) ?? [];
  const toolMessage = lastMessages.find((message) => message instanceof ToolMessage);
  assert.ok(toolMessage, "应回传错误 ToolMessage");
  const parsed = JSON.parse(String(toolMessage.content));
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /未启用邮件功能/);
  assert.equal(events.at(-1)?.type, "done");
});

test("未启用邮件功能时幻觉 send_conversation_summary 不挂起为客户端调用", async () => {
  const model = new FakeToolModel([
    [
      toolChunk("c1", "send_conversation_summary", {
        subject: "s",
        content: "c",
      }),
    ],
    [textChunk("收到")],
  ]);
  const events = await collectEvents(
    streamWorkspaceAgent({
      model,
      history: [{ role: "user", content: "hi" }],
      searchKnowledge: async () => ({ context: "", citations: [] }),
    }),
  );

  assert.equal(events.some((event) => event.type === "client_tool_call"), false);
  const lastMessages = model.calls.at(-1) ?? [];
  const toolMessage = lastMessages.find((message) => message instanceof ToolMessage);
  assert.ok(toolMessage);
  const parsed = JSON.parse(String(toolMessage.content));
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /未启用邮件功能/);
  assert.equal(events.at(-1)?.type, "done");
});
