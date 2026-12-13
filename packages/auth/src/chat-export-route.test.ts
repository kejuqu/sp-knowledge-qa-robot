import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  detectMock: vi.fn(),
  draftMock: vi.fn(),
  ragMock: vi.fn(),
  operations: [] as Array<{ table: string; op: string; value?: Record<string, unknown> }>,
  hasMessages: true,
  historyRows: [
    { role: "user", content: "考勤是怎样的？" },
    { role: "assistant", content: "每天工作8小时。" },
  ] as Array<{ role: string; content: string }>,
}));

vi.mock("@/lib/tenant-user", () => ({
  getTenantUser: async () => ({ sub: "alice", tenantId: "team" }),
}));
vi.mock("@/lib/model-config", () => ({ getModelConfigForTenant: async () => ({}) }));
vi.mock("@kqa/db", () => ({ result: async (query: unknown) => query }));
vi.mock("../../../packages/ai/src/index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../packages/ai/src/export-intent")>();
  return {
    mayRequestChatExport: actual.mayRequestChatExport,
    detectChatExportIntent: state.detectMock,
    streamChatExportDraft: state.draftMock,
    streamRagAnswer: (...args: unknown[]) => state.ragMock(...args),
  };
});
vi.mock("@kqa/auth/next", () => ({
  getSupabaseServerClient: async () => ({
    from(table: string) {
      let op = "select";
      let value: Record<string, unknown> | undefined;
      const filters: Record<string, unknown> = {};
      const query = {
        select() {
          return query;
        },
        eq(key: string, val: unknown) {
          filters[key] = val;
          return query;
        },
        gt() {
          return query;
        },
        is() {
          return query;
        },
        in() {
          return query;
        },
        order() {
          return query;
        },
        limit() {
          return query;
        },
        maybeSingle() {
          return query;
        },
        single() {
          return query;
        },
        insert(data: Record<string, unknown>) {
          op = "insert";
          value = data;
          return query;
        },
        then(resolve: (data: unknown) => unknown) {
          state.operations.push({ table, op, value });
          if (table === "conversations") return Promise.resolve(resolve({ id: "conv-1" }));
          if (table === "messages" && op === "select") {
            return Promise.resolve(resolve(state.hasMessages ? state.historyRows : []));
          }
          return Promise.resolve(resolve({ id: "msg-1" }));
        },
      };
      return query;
    },
  }),
}));

import { POST } from "../../../apps/web/src/app/api/chat/route";
import { mayRequestChatExport } from "../../../packages/ai/src/export-intent";

const conv = "11111111-1111-4111-8111-111111111111";

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://app.lvh.me/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "你好", ...body }),
  });
}

async function readNdjson(res: Response) {
  const text = await res.text();
  const [metaLine, ...eventLines] = text.trim().split("\n");
  return {
    meta: JSON.parse(metaLine),
    events: eventLines.filter(Boolean).map((line) => JSON.parse(line)),
  };
}

describe("mayRequestChatExport", () => {
  it("matches export keywords in Chinese and English case-insensitively", () => {
    expect(mayRequestChatExport("把对话导出为 Word")).toBe(true);
    expect(mayRequestChatExport("保存到工作空间")).toBe(true);
    expect(mayRequestChatExport("请帮我将当前的聊天内容总结成 QA 形式以 pdf 方式存入到工作空间")).toBe(true);
    expect(mayRequestChatExport("please EXPORT this chat")).toBe(true);
    expect(mayRequestChatExport("考勤制度是什么？")).toBe(false);
  });
});

describe("POST /api/chat desktop export intent", () => {
  beforeEach(() => {
    state.operations.length = 0;
    state.hasMessages = true;
    state.detectMock.mockReset();
    state.draftMock.mockReset();
    state.ragMock.mockReset();
    state.ragMock.mockResolvedValue({
      citations: [],
      stream: (async function* () {
        yield "RAG 回答";
      })(),
    });
  });

  it("does not run export detection when client is not desktop", async () => {
    const res = await POST(makeRequest({ message: "把对话导出为 Word" }));
    const { events } = await readNdjson(res);
    expect(state.detectMock).not.toHaveBeenCalled();
    expect(state.ragMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: "delta", content: "RAG 回答" }]);
  });

  it("falls back to RAG when desktop user asks how to export a report", async () => {
    state.detectMock.mockResolvedValue({ wantsExport: false, format: "docx" });
    const res = await POST(makeRequest({ client: "desktop", conversationId: conv, message: "如何导出报表？" }));
    const { events } = await readNdjson(res);
    expect(state.detectMock).toHaveBeenCalledTimes(1);
    expect(state.ragMock).toHaveBeenCalledTimes(1);
    expect(state.operations.filter((o) => o.table === "messages" && o.op === "insert")).toHaveLength(2);
    expect(events).toEqual([{ type: "delta", content: "RAG 回答" }]);
  });

  it("fails open to normal RAG when the export intent classifier rejects", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    state.detectMock.mockRejectedValue(new Error("provider jsonMode unsupported"));
    try {
      const res = await POST(
        makeRequest({ client: "desktop", conversationId: conv, message: "如何导出报表？" }),
      );
      const { events } = await readNdjson(res);
      expect(res.status).toBe(200);
      expect(state.ragMock).toHaveBeenCalledTimes(1);
      expect(events).toEqual([{ type: "delta", content: "RAG 回答" }]);
      expect(state.operations.filter((o) => o.table === "messages" && o.op === "insert")).toHaveLength(2);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("streams an AI-generated draft when the export command includes a transform instruction", async () => {
    state.detectMock.mockResolvedValue({
      wantsExport: true,
      format: "pdf",
      title: "考勤QA",
      instruction: "总结成 QA 形式",
    });
    state.draftMock.mockResolvedValue(
      (async function* () {
        yield "# 考勤QA\n\n";
        yield "Q1：考勤是怎样的？\nA：每天工作8小时。";
      })(),
    );

    const res = await POST(
      makeRequest({
        client: "desktop",
        conversationId: conv,
        message: "请帮我将当前的聊天内容总结成 QA 形式以 pdf 方式存入到工作空间",
      }),
    );
    const { meta, events } = await readNdjson(res);
    expect(meta).toEqual({ conversationId: conv, userMessageId: null, exportOnly: true });
    expect(state.draftMock).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: "总结成 QA 形式",
        messages: state.historyRows,
      }),
    );
    expect(events).toEqual([
      { type: "export_delta", content: "# 考勤QA\n\n" },
      { type: "export_delta", content: "Q1：考勤是怎样的？\nA：每天工作8小时。" },
      { type: "export_request", format: "pdf", title: "考勤QA", hasDraft: true },
    ]);
    expect(state.ragMock).not.toHaveBeenCalled();
    expect(state.operations.filter((o) => o.table === "messages" && o.op === "insert")).toHaveLength(0);
  });

  it("returns a non-persisted error event when draft generation fails", async () => {
    state.detectMock.mockResolvedValue({
      wantsExport: true,
      format: "pdf",
      instruction: "总结成 QA 形式",
    });
    state.draftMock.mockRejectedValue(new Error("模型连接失败"));
    const res = await POST(
      makeRequest({ client: "desktop", conversationId: conv, message: "总结成QA导出为PDF" }),
    );
    const { events } = await readNdjson(res);
    expect(events).toEqual([{ type: "error", message: "整理文档失败，请稍后重试" }]);
  });

  it("returns export_request without persisting the command or calling RAG", async () => {
    state.detectMock.mockResolvedValue({ wantsExport: true, format: "pdf", title: "考勤说明" });
    const res = await POST(
      makeRequest({ client: "desktop", conversationId: conv, message: "导出为PDF" }),
    );
    const { meta, events } = await readNdjson(res);
    expect(meta).toEqual({ conversationId: conv, userMessageId: null, exportOnly: true });
    expect(events).toEqual([{ type: "export_request", format: "pdf", title: "考勤说明", hasDraft: false }]);
    expect(state.ragMock).not.toHaveBeenCalled();
    expect(state.operations.filter((o) => o.table === "messages" && o.op === "insert")).toHaveLength(0);
  });

  it("returns a non-persisted hint when exporting a brand-new empty conversation", async () => {
    state.detectMock.mockResolvedValue({ wantsExport: true, format: "docx" });
    const res = await POST(makeRequest({ client: "desktop", message: "导出为Word" }));
    const { meta, events } = await readNdjson(res);
    expect(meta.exportOnly).toBe(true);
    expect(meta.conversationId).toBeNull();
    expect(events).toEqual([{ type: "delta", content: "当前会话还没有可导出的内容。" }]);
    expect(state.operations.filter((o) => o.op === "insert")).toHaveLength(0);
    expect(state.ragMock).not.toHaveBeenCalled();
  });

  it("returns a non-persisted hint when the conversation has no messages yet", async () => {
    state.hasMessages = false;
    state.detectMock.mockResolvedValue({ wantsExport: true, format: "md" });
    const res = await POST(
      makeRequest({ client: "desktop", conversationId: conv, message: "导出为Markdown" }),
    );
    const { events } = await readNdjson(res);
    expect(events).toEqual([{ type: "delta", content: "当前会话还没有可导出的内容。" }]);
    expect(state.operations.filter((o) => o.op === "insert")).toHaveLength(0);
  });
});
