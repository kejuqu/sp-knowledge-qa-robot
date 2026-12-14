import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  draftMock: vi.fn(),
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
vi.mock("../../../packages/ai/src/index", () => ({
  streamChatExportDraft: state.draftMock,
}));
vi.mock("@kqa/auth/next", () => ({
  getSupabaseServerClient: async () => ({
    from(table: string) {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        maybeSingle: async () =>
          table === "conversations" ? { id: "conv-1", title: "考勤说明" } : null,
        then: (resolve: (data: unknown) => unknown) =>
          Promise.resolve(resolve(state.historyRows)),
      };
      return query;
    },
  }),
}));

const { POST } = await import(
  // @vite-ignore
  "../../../apps/web/src/app/api/conversations/[id]/export-draft/route.ts"
);

const conv = "11111111-1111-4111-8111-111111111111";

describe("POST /api/conversations/[id]/export-draft", () => {
  beforeEach(() => {
    state.draftMock.mockReset();
    state.draftMock.mockResolvedValue(
      (async function* () {
        yield "# 考勤说明\n\n";
        yield "## Q1：考勤是怎样的？\n**A：**每天工作8小时。";
      })(),
    );
  });

  it("generates a markdown summary for the conversation without persisting messages", async () => {
    const res = await POST(
      new Request("http://app.lvh.me/api/conversations/x/export-draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: conv }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      title: "考勤说明",
      markdown: "# 考勤说明\n\n## Q1：考勤是怎样的？\n**A：**每天工作8小时。",
    });
    expect(state.draftMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "考勤说明",
        messages: state.historyRows,
        instruction: expect.any(String),
      }),
    );
  });

  it("rejects invalid conversation ids", async () => {
    const res = await POST(new Request("http://app.lvh.me/api"), {
      params: Promise.resolve({ id: "bad-id" }),
    });
    expect(res.status).toBe(400);
    expect(state.draftMock).not.toHaveBeenCalled();
  });
});
