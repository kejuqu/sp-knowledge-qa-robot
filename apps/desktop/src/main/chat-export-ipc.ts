import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { printHtmlToPdf } from "./chat-export-pdf";
import {
  createChatExportService,
  type ChatExportPayload,
  type ChatExportResult,
} from "./chat-export-service";
import { isAllowedAppUrl } from "./navigation";
import { createWorkspaceStore } from "./workspace-store";

export function registerChatExportIpc(options: {
  userDataDir: string;
  webAppUrl: string;
  getWindow: () => BrowserWindow | null;
  printPdf?: (html: string) => Promise<Uint8Array>;
}): void {
  const { userDataDir, webAppUrl, getWindow, printPdf = printHtmlToPdf } = options;
  const store = createWorkspaceStore(path.join(userDataDir, "workspaces.json"));
  const service = createChatExportService({ store, printPdf });

  function isTrustedSender(event: IpcMainInvokeEvent): boolean {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
    const senderUrl = event.senderFrame?.url ?? "";
    return isAllowedAppUrl(senderUrl, [webAppUrl]);
  }

  ipcMain.handle(
    "desktop:workspace:export-chat",
    async (event, payload: ChatExportPayload): Promise<ChatExportResult> => {
      if (!isTrustedSender(event)) return { ok: false, error: "非法调用来源" };
      return service.exportChat(payload);
    },
  );

  ipcMain.handle(
    "desktop:workspace:open-chat-exports",
    async (event, id: unknown): Promise<{ ok: boolean; error?: string }> => {
      if (!isTrustedSender(event)) return { ok: false, error: "非法调用来源" };
      if (typeof id !== "string" || !id || id.length > 100) {
        return { ok: false, error: "无效的工作目录 ID" };
      }
      return service.openExportDir(id);
    },
  );

  ipcMain.handle(
    "desktop:workspace:open-chat-export-file",
    async (event, id: unknown, fileName: unknown): Promise<{ ok: boolean; error?: string }> => {
      if (!isTrustedSender(event)) return { ok: false, error: "非法调用来源" };
      if (typeof id !== "string" || !id || id.length > 100) {
        return { ok: false, error: "无效的工作目录 ID" };
      }
      if (typeof fileName !== "string" || !fileName || fileName.length > 255) {
        return { ok: false, error: "无效的导出文件名" };
      }
      return service.openExportFile(id, fileName);
    },
  );
}
