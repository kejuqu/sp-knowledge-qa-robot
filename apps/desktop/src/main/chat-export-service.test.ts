import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronMock = vi.hoisted(() => ({
  browserWindows: [] as Array<{
    options: Record<string, unknown>;
    loadURL: ReturnType<typeof vi.fn>;
    printToPDF: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }>,
  openPath: vi.fn(async () => ""),
}));

vi.mock("electron", () => ({
  BrowserWindow: class {
    options: Record<string, unknown>;
    webContents: { printToPDF: ReturnType<typeof vi.fn> };
    loadURL = vi.fn(async () => undefined);
    isDestroyed = vi.fn(() => false);
    destroy = vi.fn();
    printToPDF = vi.fn(async () => Buffer.from("%PDF-1.4"));
    constructor(options: Record<string, unknown>) {
      this.options = options;
      this.webContents = { printToPDF: this.printToPDF };
      electronMock.browserWindows.push(this);
    }
  },
  shell: { openPath: electronMock.openPath },
}));

import { printHtmlToPdf } from "./chat-export-pdf";
import {
  MAX_EXPORT_MESSAGE_CHARS,
  MAX_EXPORT_MESSAGES,
  allocateExportPath,
  createChatExportService,
  sanitizeExportFileName,
  validateChatExportPayload,
  type ChatExportPayload,
} from "./chat-export-service";
import { createWorkspaceStore } from "./workspace-store";

describe("chat-export-service", () => {
  let tempDir: string;
  let workspacePath: string;
  let store: ReturnType<typeof createWorkspaceStore>;
  let workspaceId: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-export-test-"));
    workspacePath = path.join(tempDir, "workspace");
    fs.mkdirSync(workspacePath);
    store = createWorkspaceStore(path.join(tempDir, "workspaces.json"));
    workspaceId = store.add(workspacePath).id;
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function makePayload(overrides: Partial<ChatExportPayload> = {}): ChatExportPayload {
    return {
      workspaceId,
      format: "md",
      fileName: "report",
      title: "考勤说明",
      includeCitations: true,
      messages: [
        { role: "user", content: "考勤是怎样的？" },
        { role: "assistant", content: "每天工作 8 小时。" },
      ],
      ...overrides,
    };
  }

  it("sanitizes path traversal and empty names", () => {
    expect(sanitizeExportFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeExportFileName("..")).toBe("chat-export");
    expect(sanitizeExportFileName("   ")).toBe("chat-export");
    expect(sanitizeExportFileName("notes.v1")).toBe("notes.v1");
    expect(sanitizeExportFileName("con..docx")).toBe("con");
  });

  it("allocates non-colliding -2 and -3 paths", () => {
    const dir = path.join(workspacePath, "chat-exports");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "report.docx"), "original");
    expect(path.basename(allocateExportPath(dir, "report.docx"))).toBe("report-2.docx");
    fs.writeFileSync(path.join(dir, "report-2.docx"), "second");
    expect(path.basename(allocateExportPath(dir, "report.docx"))).toBe("report-3.docx");
  });

  it("rejects oversized payloads, unknown formats, and unknown workspaces", () => {
    expect(
      validateChatExportPayload({
        ...makePayload(),
        messages: Array.from({ length: MAX_EXPORT_MESSAGES + 1 }, () => ({ role: "user", content: "hi" })),
      }),
    ).toMatch(/500/);
    expect(
      validateChatExportPayload(makePayload({ messages: [{ role: "user", content: "x".repeat(MAX_EXPORT_MESSAGE_CHARS + 1) }] })),
    ).toBeTruthy();
    expect(
      validateChatExportPayload(
        makePayload({
          messages: [
            { role: "user", content: "x".repeat(3_000_000) },
            { role: "assistant", content: "y".repeat(3_000_000) },
          ],
        }),
      ),
    ).toBeTruthy();
    expect(validateChatExportPayload(makePayload({ format: "exe" as never }))).toBeTruthy();
    expect(validateChatExportPayload(makePayload({ workspaceId: "missing" }))).toBeNull();
    expect(validateChatExportPayload(makePayload(), { workspaceExists: false })).toBeTruthy();
  });

  it("writes markdown inside chat-exports without overwriting existing files", async () => {
    const service = createChatExportService({ store, printPdf: vi.fn() });
    const first = await service.exportChat(makePayload({ fileName: "../../escape" }));
    const second = await service.exportChat(makePayload({ fileName: "escape.md" }));

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const expectedDir = path.join(fs.realpathSync(workspacePath), "chat-exports");
    expect(first.filePath).toBe(path.join(expectedDir, "escape.md"));
    expect(second.filePath).toBe(path.join(expectedDir, "escape-2.md"));
    expect(fs.existsSync(path.join(workspacePath, "escape.md"))).toBe(false);
    expect(fs.readFileSync(first.filePath, "utf8")).toContain("每天工作 8 小时");
  });

  it("exports pdf via injected printPdf and cleans up temp file on failure", async () => {
    const printPdf = vi.fn(async () => new Uint8Array(Buffer.from("%PDF-1.4")));
    const service = createChatExportService({ store, printPdf });
    const result = await service.exportChat(makePayload({ format: "pdf", fileName: "考勤" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fileName).toBe("考勤.pdf");
      expect(fs.readFileSync(result.filePath, "utf8")).toBe("%PDF-1.4");
    }
    expect(printPdf).toHaveBeenCalledWith(expect.stringContaining('charset="utf-8"'));

    const failing = createChatExportService({
      store,
      printPdf: vi.fn(async () => {
        throw new Error("pdf boom");
      }),
    });
    const failed = await failing.exportChat(makePayload({ format: "pdf", fileName: "broken" }));
    expect(failed.ok).toBe(false);
    expect(fs.existsSync(path.join(workspacePath, "chat-exports", "broken.pdf"))).toBe(false);
  });

  it("rejects a deleted workspace root instead of recreating it", async () => {
    fs.rmSync(workspacePath, { recursive: true, force: true });
    const service = createChatExportService({ store, printPdf: vi.fn() });
    const result = await service.exportChat(makePayload());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("工作目录不存在");
    expect(fs.existsSync(workspacePath)).toBe(false);
    expect((await service.openExportDir(workspaceId)).ok).toBe(false);
  });

  it("rejects a symlinked chat-exports directory escaping the workspace", async () => {
    const outsideDir = path.join(tempDir, "outside");
    fs.mkdirSync(outsideDir);
    fs.symlinkSync(outsideDir, path.join(workspacePath, "chat-exports"), "dir");
    const service = createChatExportService({ store, printPdf: vi.fn() });
    const result = await service.exportChat(makePayload());
    expect(result.ok).toBe(false);
    expect(fs.readdirSync(outsideDir)).toEqual([]);
  });

  it("never follows a pre-existing .kqa-tmp symlink", async () => {
    const dir = path.join(workspacePath, "chat-exports");
    fs.mkdirSync(dir);
    const victim = path.join(tempDir, "victim.txt");
    fs.writeFileSync(victim, "keep me");
    fs.symlinkSync(victim, path.join(dir, "escape.md.kqa-tmp"));

    const service = createChatExportService({ store, printPdf: vi.fn() });
    const result = await service.exportChat(makePayload({ fileName: "escape.md" }));
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(victim, "utf8")).toBe("keep me");
  });

  it("opens a previously exported file inside chat-exports and rejects traversal or missing files", async () => {
    const openPath = vi.fn(async () => "");
    const service = createChatExportService({ store, printPdf: vi.fn(), openPath });
    const exported = await service.exportChat(makePayload({ format: "md", fileName: "考勤QA" }));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const opened = await service.openExportFile(workspaceId, exported.fileName);
    expect(opened).toEqual({ ok: true });
    expect(openPath).toHaveBeenCalledWith(exported.filePath);

    for (const badName of ["../outside.pdf", "/etc/passwd", "sub/考勤QA.pdf", ""]) {
      const rejected = await service.openExportFile(workspaceId, badName);
      expect(rejected.ok).toBe(false);
    }
    const missing = await service.openExportFile(workspaceId, "not-exist.pdf");
    expect(missing.ok).toBe(false);
    expect(openPath).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed or oversized citation payloads", async () => {
    const service = createChatExportService({ store, printPdf: vi.fn() });
    const malformed = await service.exportChat(
      makePayload({
        messages: [{ role: "assistant", content: "ok", citations: "bad" as never }],
      }),
    );
    expect(malformed.ok).toBe(false);

    const tooMany = await service.exportChat(
      makePayload({
        messages: [
          {
            role: "assistant",
            content: "ok",
            citations: Array.from({ length: 51 }, (_, i) => ({
              documentId: `d${i}`,
              filename: "a.pdf",
              chunkIndex: 0,
              content: "x",
            })),
          },
        ],
      }),
    );
    expect(tooMany.ok).toBe(false);

    const oversized = await service.exportChat(
      makePayload({
        messages: [
          { role: "user", content: "x".repeat(4_000_000) },
          {
            role: "assistant",
            content: "ok",
            citations: [{ documentId: "d1", filename: "a.pdf", chunkIndex: 0, content: "y".repeat(2_000_000) }],
          },
        ],
      }),
    );
    expect(oversized.ok).toBe(false);
    expect(fs.existsSync(path.join(workspacePath, "chat-exports"))).toBe(false);
  });
});

describe("printHtmlToPdf", () => {
  beforeEach(() => {
    electronMock.browserWindows.length = 0;
  });

  it("renders offscreen, prints A4 PDF, and destroys the window", async () => {
    const bytes = await printHtmlToPdf("<html><body>中文</body></html>");
    expect(Buffer.from(bytes).toString()).toBe("%PDF-1.4");
    const win = electronMock.browserWindows[0];
    expect(win.options.show).toBe(false);
    expect(win.loadURL).toHaveBeenCalledWith(expect.stringContaining("data:text/html"));
    expect(win.printToPDF).toHaveBeenCalledWith({ printBackground: true, pageSize: "A4" });
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });

  it("destroys the hidden window when printToPDF rejects", async () => {
    const winPromise = printHtmlToPdf("<html></html>");
    const win = electronMock.browserWindows[0];
    win.printToPDF.mockRejectedValueOnce(new Error("print failed"));
    await expect(winPromise).rejects.toThrow("print failed");
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });
});
