import test from "node:test";
import assert from "node:assert/strict";
import type { DesktopBridge, DesktopWorkspace } from "../types/desktop";
import type { ClientToolCallEvent } from "./chat-stream";
import {
  buildCancelledToolResult,
  buildWorkspaceExportPayload,
  buildWorkspaceToolResult,
  executeReadOnlyWorkspaceTool,
  getToolStepLabelKey,
  isExplicitDirectSendTrigger,
  isReadOnlyWorkspaceTool,
  resolveSendSummaryEmailCall,
} from "./chat-workspace-tools";

const workspace: DesktopWorkspace = {
  id: "w1",
  name: "资料目录",
  path: "/tmp/w1",
  addedAt: "2026-12-15T00:00:00.000Z",
  lastSyncedAt: "2026-12-15T01:00:00.000Z",
};

function createCall(
  name: ClientToolCallEvent["name"],
  args: Record<string, unknown> = {},
): ClientToolCallEvent {
  return { toolCallId: "call-1", name, args, turnMessages: [] };
}

function createBridge(overrides: Partial<DesktopBridge["workspaces"]> = {}): DesktopBridge {
  return {
    platform: "darwin",
    workspaces: {
      list: async () => [workspace],
      pick: async () => null,
      remove: async () => ({ ok: true }),
      open: async () => ({ ok: true }),
      sync: async () => ({
        ok: true,
        summary: {
          total: 0,
          downloaded: 0,
          updated: 0,
          skipped: 0,
          removed: 0,
          failed: 0,
          errors: [],
          targetDir: "/tmp/w1/knowledge-base",
        },
      }),
      onSyncProgress: () => () => {},
      exportChat: async () => ({
        ok: true,
        filePath: "/tmp/w1/chat-exports/a.md",
        fileName: "a.md",
      }),
      openChatExports: async () => ({ ok: true }),
      openChatExportFile: async () => ({ ok: true }),
      ...overrides,
    },
  };
}

test("list_workspaces returns the workspace JSON array", async () => {
  const result = await executeReadOnlyWorkspaceTool(createBridge(), createCall("list_workspaces"));

  assert.deepEqual(JSON.parse(result), [workspace]);
});

test("open_workspace_location opens a named chat export through IPC", async () => {
  const calls: Array<[string, string]> = [];
  const bridge = createBridge({
    openChatExportFile: async (workspaceId, fileName) => {
      calls.push([workspaceId, fileName]);
      return { ok: true };
    },
  });

  const result = await executeReadOnlyWorkspaceTool(
    bridge,
    createCall("open_workspace_location", {
      workspaceId: "w1",
      target: "chat-exports",
      fileName: "指引.docx",
    }),
  );

  assert.deepEqual(JSON.parse(result), { ok: true });
  assert.deepEqual(calls, [["w1", "指引.docx"]]);
});

test("open_workspace_location routes root, knowledge-base, and export directory targets", async () => {
  const calls: string[] = [];
  const bridge = createBridge({
    open: async (workspaceId, target) => {
      calls.push(`open:${workspaceId}:${target}`);
      return { ok: true };
    },
    openChatExports: async (workspaceId) => {
      calls.push(`exports:${workspaceId}`);
      return { ok: true };
    },
  });

  for (const target of ["root", "knowledge-base", "chat-exports"]) {
    const result = await executeReadOnlyWorkspaceTool(
      bridge,
      createCall("open_workspace_location", { workspaceId: "w1", target }),
    );
    assert.deepEqual(JSON.parse(result), { ok: true });
  }

  assert.deepEqual(calls, ["open:w1:root", "open:w1:knowledge-base", "exports:w1"]);
});

test("open_workspace_location rejects traversal and invalid file names without IPC", async () => {
  let ipcCalls = 0;
  const bridge = createBridge({
    open: async () => {
      ipcCalls += 1;
      return { ok: true };
    },
    openChatExports: async () => {
      ipcCalls += 1;
      return { ok: true };
    },
    openChatExportFile: async () => {
      ipcCalls += 1;
      return { ok: true };
    },
  });

  for (const fileName of [
    "../escape",
    ".",
    "..",
    "",
    "nested/file",
    "..\\escape",
    "nested\\file",
    "C:\\escape",
  ]) {
    const result = await executeReadOnlyWorkspaceTool(
      bridge,
      createCall("open_workspace_location", {
        workspaceId: "w1",
        target: "chat-exports",
        fileName,
      }),
    );
    const parsed = JSON.parse(result) as { ok: boolean; error?: string };
    assert.equal(parsed.ok, false, fileName);
    assert.equal(typeof parsed.error, "string", fileName);
  }

  assert.equal(ipcCalls, 0);
});

test("read-only executor returns an error result for invalid tool arguments", async () => {
  let ipcCalls = 0;
  const bridge = createBridge({
    open: async () => {
      ipcCalls += 1;
      return { ok: true };
    },
  });

  const missingWorkspace = JSON.parse(
    await executeReadOnlyWorkspaceTool(
      bridge,
      createCall("open_workspace_location", { workspaceId: " ", target: "root" }),
    ),
  ) as { ok: boolean };
  const invalidTarget = JSON.parse(
    await executeReadOnlyWorkspaceTool(
      bridge,
      createCall("open_workspace_location", { workspaceId: "w1", target: "other" }),
    ),
  ) as { ok: boolean };
  const unsupportedTool = JSON.parse(
    await executeReadOnlyWorkspaceTool(bridge, createCall("sync_documents", { workspaceId: "w1" })),
  ) as { ok: boolean };

  assert.equal(missingWorkspace.ok, false);
  assert.equal(invalidTarget.ok, false);
  assert.equal(unsupportedTool.ok, false);
  assert.equal(ipcCalls, 0);
});

test("read-only executor converts bridge rejection to an error JSON result", async () => {
  const bridge = createBridge({
    list: async () => {
      throw new Error("IPC unavailable");
    },
  });

  const result = await executeReadOnlyWorkspaceTool(bridge, createCall("list_workspaces"));

  assert.deepEqual(JSON.parse(result), { ok: false, error: "IPC unavailable" });
});

test("buildWorkspaceExportPayload requires content for a summary", () => {
  assert.throws(
    () =>
      buildWorkspaceExportPayload(
        {
          workspaceId: "w1",
          format: "docx",
          fileName: "guide.docx",
          title: "入职指引",
          scope: "summary",
        },
        [],
      ),
    /content/,
  );
});

test("buildWorkspaceExportPayload builds a titled summary without history", () => {
  const payload = buildWorkspaceExportPayload(
    {
      workspaceId: "w1",
      format: "docx",
      fileName: "guide.docx",
      title: "入职指引",
      scope: "summary",
      content: "# 指引",
      includeCitations: true,
    },
    [],
  );

  assert.deepEqual(payload, {
    workspaceId: "w1",
    format: "docx",
    fileName: "guide.docx",
    title: "入职指引",
    messages: [{ role: "assistant", content: "# 指引", citations: null }],
    includeCitations: true,
  });
});

test("buildWorkspaceExportPayload enforces the 30000-character summary content limit", () => {
  const args = {
    workspaceId: "w1",
    format: "md",
    fileName: "guide.md",
    title: "入职指引",
    scope: "summary",
  };

  const boundaryPayload = buildWorkspaceExportPayload({ ...args, content: "x".repeat(30_000) }, []);
  assert.equal(boundaryPayload.messages[0]?.content.length, 30_000);
  assert.throws(
    () => buildWorkspaceExportPayload({ ...args, content: "x".repeat(30_001) }, []),
    /30000/,
  );
});

test("buildWorkspaceExportPayload maps conversation history", () => {
  const payload = buildWorkspaceExportPayload(
    {
      workspaceId: "w1",
      format: "md",
      fileName: "conversation.md",
      title: "报销问答",
      scope: "conversation",
      includeCitations: false,
    },
    [
      {
        id: "m1",
        role: "user",
        content: "如何报销？",
        citations: [
          {
            documentId: "d1",
            filename: "制度.pdf",
            chunkIndex: 0,
            content: "报销流程",
            score: 0.9,
          },
        ],
      },
      { id: "m2", role: "assistant", content: "先提交申请。" },
    ],
  );

  assert.deepEqual(payload, {
    workspaceId: "w1",
    format: "md",
    fileName: "conversation.md",
    title: "报销问答",
    messages: [
      { role: "user", content: "如何报销？", citations: null },
      { role: "assistant", content: "先提交申请。", citations: null },
    ],
    includeCitations: false,
  });
});

test("buildWorkspaceExportPayload rejects unsupported formats and malformed required args", () => {
  const validArgs = {
    workspaceId: "w1",
    format: "docx",
    fileName: "guide.docx",
    title: "入职指引",
    scope: "conversation",
  };

  for (const args of [
    { ...validArgs, format: "exe" },
    { ...validArgs, workspaceId: "" },
    { ...validArgs, fileName: 42 },
    { ...validArgs, title: " " },
    { ...validArgs, scope: "answer" },
    { ...validArgs, includeCitations: "yes" },
  ]) {
    assert.throws(() => buildWorkspaceExportPayload(args, []));
  }
});

test("buildWorkspaceToolResult caps tool JSON at 50000 characters", () => {
  const message = buildWorkspaceToolResult(createCall("list_workspaces"), {
    data: "x".repeat(50_100),
  });

  assert.equal(message.role, "tool");
  assert.equal(message.toolCallId, "call-1");
  assert.equal(message.name, "list_workspaces");
  assert.equal(message.content.length, 50_000);
});

test("buildCancelledToolResult returns valid bounded cancellation JSON", () => {
  const message = buildCancelledToolResult(createCall("sync_documents"));

  assert.equal(message.role, "tool");
  assert.equal(message.toolCallId, "call-1");
  assert.equal(message.name, "sync_documents");
  assert.ok(message.content.length < 50_000);
  assert.deepEqual(JSON.parse(message.content), {
    ok: false,
    cancelled: true,
    error: "用户取消了操作",
  });
});

test("getToolStepLabelKey maps workspace tools and falls back for unknown tools", () => {
  const labels: Array<[string, string]> = [
    ["search_knowledge_base", "检索知识库"],
    ["list_workspaces", "读取工作目录"],
    ["sync_documents", "同步文档到本地"],
    ["export_workspace_document", "保存文档到工作空间"],
    ["open_workspace_location", "打开本地目录"],
    ["unknown_tool", "执行工具"],
  ];

  for (const [name, label] of labels) {
    assert.equal(getToolStepLabelKey(name), label, name);
  }
});

test("isReadOnlyWorkspaceTool only accepts list and open location tools", () => {
  assert.equal(isReadOnlyWorkspaceTool("list_workspaces"), true);
  assert.equal(isReadOnlyWorkspaceTool("open_workspace_location"), true);
  assert.equal(isReadOnlyWorkspaceTool("sync_documents"), false);
  assert.equal(isReadOnlyWorkspaceTool("export_workspace_document"), false);
  assert.equal(isReadOnlyWorkspaceTool("search_knowledge_base"), false);
});

test("getToolStepLabelKey 映射邮件工具名", () => {
  assert.equal(getToolStepLabelKey("find_team_user"), "查找团队成员");
  assert.equal(getToolStepLabelKey("send_conversation_summary"), "发送总结邮件");
});

test("isExplicitDirectSendTrigger 识别明确的直发表述", () => {
  assert.equal(isExplicitDirectSendTrigger("总结当前内容直接发送给张三"), true);
  assert.equal(isExplicitDirectSendTrigger("总结当前内容发给张三，不用确认"), true);
  assert.equal(isExplicitDirectSendTrigger("总结当前内容发送给张三"), false);
  assert.equal(isExplicitDirectSendTrigger("发给他吧"), false);
  // "直接"与"发送"之间隔了其他词（如"通过邮箱"）同样是直发指令
  assert.equal(isExplicitDirectSendTrigger("总结以上的信息然后直接通过邮箱发送给 jakequc1"), true);
  assert.equal(isExplicitDirectSendTrigger("直接发邮件给 jakequc1"), true);
  // 否定表述不算直发
  assert.equal(isExplicitDirectSendTrigger("不要直接发送给张三，先给我看看"), false);
  assert.equal(isExplicitDirectSendTrigger("别直接发，先确认一下内容"), false);
});

function createSummaryCall(args: Record<string, unknown>): ClientToolCallEvent {
  return { toolCallId: "call-9", name: "send_conversation_summary", args, turnMessages: [] };
}

const summaryArgs = {
  toName: "张三",
  toEmail: "zhangsan@example.com",
  subject: "对话总结",
  content: "总结正文",
};

test("direct + 直发关键词 + 合法收件人：跳过弹窗直接发送", async () => {
  const sentInputs: unknown[] = [];
  let confirmCalled = false;
  const result = await resolveSendSummaryEmailCall(createSummaryCall({ ...summaryArgs, direct: true }), {
    conversationId: "conv-1",
    triggerMessage: "总结当前内容直接发送给张三",
    confirm: async () => {
      confirmCalled = true;
      return null;
    },
    send: async (input) => {
      sentInputs.push(input);
      return { ok: true, status: "queued" };
    },
  });

  assert.equal(confirmCalled, false, "直发路径不应弹窗");
  assert.deepEqual(sentInputs, [
    {
      idempotencyKey: "conv-1:call-9",
      to: "zhangsan@example.com",
      subject: "对话总结",
      text: "总结正文",
    },
  ]);
  assert.deepEqual(JSON.parse(result), { ok: true, status: "queued" });
});

test("direct 但用户原话无直发关键词：降级为确认弹窗", async () => {
  const sentInputs: unknown[] = [];
  const confirmed = { to: "edited@example.com", subject: "改后的主题", content: "改后的正文" };
  const result = await resolveSendSummaryEmailCall(createSummaryCall({ ...summaryArgs, direct: true }), {
    conversationId: "conv-1",
    triggerMessage: "总结当前内容发送给张三",
    confirm: async (draft) => {
      assert.equal(draft.toEmail, "zhangsan@example.com");
      assert.equal(draft.subject, "对话总结");
      return confirmed;
    },
    send: async (input) => {
      sentInputs.push(input);
      return { ok: true, status: "queued" };
    },
  });

  assert.deepEqual(sentInputs, [
    {
      idempotencyKey: "conv-1:call-9",
      to: "edited@example.com",
      subject: "改后的主题",
      text: "改后的正文",
    },
  ]);
  assert.deepEqual(JSON.parse(result), { ok: true, status: "queued" });
});

test("用户在弹窗中取消：不发送，结果 cancelled", async () => {
  let sendCalled = false;
  const result = await resolveSendSummaryEmailCall(createSummaryCall(summaryArgs), {
    conversationId: "conv-1",
    triggerMessage: "总结当前内容发送给张三",
    confirm: async () => null,
    send: async () => {
      sendCalled = true;
      return { ok: true, status: "queued" };
    },
  });

  assert.equal(sendCalled, false, "取消后不能发送");
  assert.deepEqual(JSON.parse(result), { ok: false, cancelled: true });
});

test("发送失败时把错误带回工具结果", async () => {
  const result = await resolveSendSummaryEmailCall(createSummaryCall({ ...summaryArgs, direct: true }), {
    conversationId: "conv-1",
    triggerMessage: "总结当前内容直接发送给张三",
    confirm: async () => null,
    send: async () => ({ ok: false, status: "failed", error: "SMTP down" }),
  });
  assert.deepEqual(JSON.parse(result), { ok: false, status: "failed", error: "SMTP down" });
});
