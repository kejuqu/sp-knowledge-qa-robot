import { describe, expect, it, vi } from "vitest";
import {
  buildDraftExportSnapshot,
  buildExportSnapshot,
  exportChatWithWorkspace,
  formatChatExportError,
} from "../../../apps/web/src/lib/chat-export";

const messages = [
  { id: "u1", role: "user" as const, content: "  考勤制度是怎样的？  " },
  {
    id: "a1",
    role: "assistant" as const,
    content: "每天工作8小时。",
    citations: [
      { documentId: "d1", filename: "员工手册.pdf", chunkIndex: 0, content: "每天8小时", score: 0.9 },
    ],
  },
  { id: "u2", role: "user" as const, content: "迟到呢？" },
  {
    id: "a2",
    role: "assistant" as const,
    content: "迟到15分钟以内扣绩效。",
    citations: [
      { documentId: "d2", filename: "考勤细则.docx", chunkIndex: 2, content: "迟到15分钟", score: 0.8 },
    ],
  },
];

describe("buildExportSnapshot", () => {
  it("exports the whole conversation in order with citations and a trimmed title", () => {
    const snapshot = buildExportSnapshot(messages, { scope: "conversation", includeCitations: true });
    expect(snapshot.title).toBe("考勤制度是怎样的？");
    expect(snapshot.messages).toHaveLength(4);
    expect(snapshot.messages[1].citations?.[0].filename).toBe("员工手册.pdf");
  });

  it("truncates long conversation titles to 40 characters", () => {
    const longTitle = "长".repeat(50);
    const snapshot = buildExportSnapshot(
      [{ id: "u1", role: "user", content: longTitle }],
      { scope: "conversation", includeCitations: true },
    );
    expect(snapshot.title).toHaveLength(40);
  });

  it("exports only the target answer with its preceding question", () => {
    const snapshot = buildExportSnapshot(messages, {
      scope: "answer",
      targetMessageId: "a2",
      includeCitations: true,
    });
    expect(snapshot.title).toBe("迟到呢？");
    expect(snapshot.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(snapshot.messages[1].content).toBe("迟到15分钟以内扣绩效。");
  });

  it("returns an empty message list when the target answer is missing", () => {
    const snapshot = buildExportSnapshot(messages, {
      scope: "answer",
      targetMessageId: "missing",
      includeCitations: true,
    });
    expect(snapshot.messages).toEqual([]);
  });

  it("strips citations when includeCitations is false", () => {
    const snapshot = buildExportSnapshot(messages, { scope: "conversation", includeCitations: false });
    expect(snapshot.messages.every((m) => !m.citations)).toBe(true);
  });
});

describe("buildDraftExportSnapshot", () => {
  it("wraps the AI markdown draft as an assistant message with deduplicated citations", () => {
    const duplicated = [...messages, { ...messages[1], id: "a1-copy" }];
    const snapshot = buildDraftExportSnapshot("# 考勤QA\n\n## Q1：考勤是怎样的？\n**A：**每天工作8小时。", duplicated, {
      includeCitations: true,
      fallbackTitle: "考勤QA",
    });
    expect(snapshot.title).toBe("考勤QA");
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0].role).toBe("assistant");
    expect(snapshot.messages[0].content).toContain("## Q1");
    expect(snapshot.messages[0].citations).toHaveLength(2);
  });

  it("omits citations when includeCitations is false and falls back to a default title", () => {
    const snapshot = buildDraftExportSnapshot("正文", [], { includeCitations: false });
    expect(snapshot.title).toBe("会话导出");
    expect(snapshot.messages).toEqual([{ role: "assistant", content: "正文", citations: null }]);
  });
});

describe("exportChatWithWorkspace", () => {
  const payload = {
    workspaceId: "",
    format: "docx" as const,
    fileName: "report",
    title: "报告",
    messages: [{ role: "user" as const, content: "你好", citations: null }],
    includeCitations: true,
  };

  it("picks a folder when no workspace exists and continues the export immediately", async () => {
    const pickWorkspace = vi.fn(async () => ({ id: "ws-new", name: "docs", path: "/docs", addedAt: "2026-12-13" }));
    const exportChat = vi.fn(async () => ({ ok: true as const, filePath: "/docs/chat-exports/report.docx", fileName: "report.docx" }));
    const outcome = await exportChatWithWorkspace({ pickWorkspace, exportChat }, payload);
    expect(outcome.cancelled).toBe(false);
    expect(outcome.pickedWorkspace?.id).toBe("ws-new");
    expect(exportChat).toHaveBeenCalledWith({ ...payload, workspaceId: "ws-new" });
    expect(outcome.result?.ok).toBe(true);
  });

  it("stops cleanly when the folder picker is cancelled", async () => {
    const pickWorkspace = vi.fn(async () => null);
    const exportChat = vi.fn();
    const outcome = await exportChatWithWorkspace({ pickWorkspace, exportChat }, payload);
    expect(outcome).toEqual({ cancelled: true });
    expect(exportChat).not.toHaveBeenCalled();
  });

  it("uses the existing workspaceId without opening the picker", async () => {
    const pickWorkspace = vi.fn();
    const exportChat = vi.fn(async () => ({ ok: true as const, filePath: "/a", fileName: "a.docx" }));
    const outcome = await exportChatWithWorkspace(
      { pickWorkspace, exportChat },
      { ...payload, workspaceId: "ws-1" },
    );
    expect(pickWorkspace).not.toHaveBeenCalled();
    expect(exportChat).toHaveBeenCalledWith({ ...payload, workspaceId: "ws-1" });
    expect(outcome.result?.ok).toBe(true);
  });
});

describe("formatChatExportError", () => {
  it("maps a missing Electron export handler to a friendly restart hint", () => {
    const staleError = new Error(
      "Error invoking remote method 'desktop:workspace:export-chat': Error: No handler registered for 'desktop:workspace:export-chat'",
    );
    expect(formatChatExportError(staleError)).toBe(
      "桌面客户端尚未加载导出功能，请完全退出（Cmd+Q）并重新启动客户端后重试。",
    );
  });

  it("keeps ordinary error messages unchanged", () => {
    expect(formatChatExportError(new Error("目标工作目录不存在或已被删除"))).toBe(
      "目标工作目录不存在或已被删除",
    );
    expect(formatChatExportError("boom")).toBe("boom");
  });
});
