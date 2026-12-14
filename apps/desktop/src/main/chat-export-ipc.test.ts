import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";

const electronMock = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  openPath: vi.fn(async () => ""),
}));

vi.mock("electron", () => ({
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      electronMock.handlers.set(channel, handler);
    },
  },
  shell: { openPath: electronMock.openPath },
}));

import { registerChatExportIpc } from "./chat-export-ipc";

describe("chat-export-ipc", () => {
  let tempDir: string;
  let workspaceId: string;
  let win: BrowserWindow;

  beforeEach(() => {
    electronMock.handlers.clear();
    electronMock.openPath.mockClear();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-export-ipc-"));
    const workspaceDir = path.join(tempDir, "ws");
    fs.mkdirSync(workspaceDir);
    fs.writeFileSync(
      path.join(tempDir, "workspaces.json"),
      JSON.stringify([
        { id: "ws-1", name: "ws", path: fs.realpathSync(workspaceDir), addedAt: "2026-12-13T00:00:00Z" },
      ]),
    );
    workspaceId = "ws-1";
    win = { webContents: {}, isDestroyed: () => false } as unknown as BrowserWindow;
    registerChatExportIpc({
      userDataDir: tempDir,
      webAppUrl: "http://app.lvh.me:3100",
      getWindow: () => win,
      printPdf: async () => new Uint8Array(Buffer.from("%PDF-1.4")),
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function trustedEvent(url = "http://app.lvh.me:3100/chat"): IpcMainInvokeEvent {
    return { sender: win.webContents, senderFrame: { url } } as unknown as IpcMainInvokeEvent;
  }

  it("rejects untrusted senders and untrusted frame URLs", async () => {
    const exportHandler = electronMock.handlers.get("desktop:workspace:export-chat")!;
    const payload = {
      workspaceId,
      format: "md",
      fileName: "test",
      title: "测试",
      messages: [{ role: "user", content: "你好" }],
      includeCitations: true,
    };
    const untrusted = { sender: {}, senderFrame: { url: "http://app.lvh.me:3100/chat" } };
    expect(await exportHandler(untrusted, payload)).toEqual({ ok: false, error: "非法调用来源" });
    expect(await exportHandler(trustedEvent("https://evil.example.com/"), payload)).toEqual({
      ok: false,
      error: "非法调用来源",
    });
    expect(await electronMock.handlers.get("desktop:workspace:open-chat-exports")!(untrusted, workspaceId)).toEqual({
      ok: false,
      error: "非法调用来源",
    });
  });

  it("exports a file for trusted senders and opens the export directory", async () => {
    const exportHandler = electronMock.handlers.get("desktop:workspace:export-chat")!;
    const result = await exportHandler(
      trustedEvent(),
      {
        workspaceId,
        format: "docx",
        fileName: "",
        title: "考勤制度",
        messages: [{ role: "assistant", content: "每天工作 8 小时" }],
        includeCitations: true,
      },
    ) as { ok: boolean; fileName?: string };
    // Empty fileName is rejected with a clear validation error
    expect(result).toEqual({ ok: false, error: "文件名不能为空" });

    const ok = await exportHandler(trustedEvent(), {
      workspaceId,
      format: "docx",
      fileName: "考勤制度",
      title: "考勤制度",
      messages: [{ role: "assistant", content: "每天工作 8 小时" }],
      includeCitations: true,
    }) as { ok: boolean; fileName?: string };
    expect(ok.ok).toBe(true);
    expect(ok.fileName).toBe("考勤制度.docx");

    const opened = await electronMock.handlers.get("desktop:workspace:open-chat-exports")!(
      trustedEvent(),
      workspaceId,
    );
    expect(opened).toEqual({ ok: true });
    expect(electronMock.openPath).toHaveBeenCalledWith(
      path.join(fs.realpathSync(path.join(tempDir, "ws")), "chat-exports"),
    );

    const openFileHandler = electronMock.handlers.get("desktop:workspace:open-chat-export-file")!;
    const openUntrusted = await openFileHandler(
      { sender: {}, senderFrame: { url: "http://app.lvh.me:3100/chat" } },
      workspaceId,
      ok.fileName,
    );
    expect(openUntrusted).toEqual({ ok: false, error: "非法调用来源" });

    const openFile = await openFileHandler(trustedEvent(), workspaceId, ok.fileName);
    expect(openFile).toEqual({ ok: true });
    expect(electronMock.openPath).toHaveBeenCalledWith(
      path.join(fs.realpathSync(path.join(tempDir, "ws")), "chat-exports", ok.fileName!),
    );
  });
});
