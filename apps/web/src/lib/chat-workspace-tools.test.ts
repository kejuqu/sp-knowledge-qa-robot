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
  isReadOnlyWorkspaceTool,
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
