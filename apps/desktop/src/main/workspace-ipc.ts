import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { SyncProgress, SyncSummary } from "./knowledge-sync";
import { isAllowedAppUrl } from "./navigation";
import { createWorkspaceStore, type WorkspaceDirectory } from "./workspace-store";
import {
  createWorkspaceService,
  type WorkspaceOpenTarget,
} from "./workspace-service";
import { WORKSPACE_SYNC_PROGRESS_CHANNEL } from "./workspace-protocol";

export { WORKSPACE_SYNC_PROGRESS_CHANNEL };
export type { WorkspaceOpenTarget };

export interface WorkspaceSyncProgressEvent {
  workspaceId: string;
  progress: SyncProgress;
}

export type WorkspaceSyncResult =
  | { ok: true; summary: SyncSummary }
  | { ok: false; error: string };

export function registerWorkspaceIpc(options: {
  userDataDir: string;
  webAppUrl: string;
  getWindow: () => BrowserWindow | null;
  fetchWithSession: (url: string) => Promise<Response>;
}): void {
  const { userDataDir, webAppUrl, getWindow, fetchWithSession } = options;
  const store = createWorkspaceStore(path.join(userDataDir, "workspaces.json"));
  const service = createWorkspaceService({
    store,
    webAppUrl,
    fetchImpl: fetchWithSession,
    emitProgress: (workspaceId, progress) => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return;
      const payload: WorkspaceSyncProgressEvent = { workspaceId, progress };
      win.webContents.send(WORKSPACE_SYNC_PROGRESS_CHANNEL, payload);
    },
  });

  function isTrustedSender(event: IpcMainInvokeEvent): boolean {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
    const senderUrl = event.senderFrame?.url ?? "";
    return isAllowedAppUrl(senderUrl, [webAppUrl]);
  }

  function parseWorkspaceId(value: unknown): string | null {
    return typeof value === "string" && value.length > 0 && value.length <= 100 ? value : null;
  }

  function parseDocumentIds(value: unknown): string[] | undefined {
    if (!value || typeof value !== "object") return undefined;
    const ids = (value as { documentIds?: unknown }).documentIds;
    if (!Array.isArray(ids) || ids.length > 1000) return undefined;
    if (!ids.every((id): id is string => typeof id === "string" && id.length <= 100)) {
      return undefined;
    }
    return ids;
  }

  ipcMain.handle("desktop:workspace:list", (event): WorkspaceDirectory[] => {
    if (!isTrustedSender(event)) return [];
    return store.list();
  });

  ipcMain.handle("desktop:workspace:pick", async (event): Promise<WorkspaceDirectory | null> => {
    const win = getWindow();
    if (!isTrustedSender(event) || !win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: "选择工作目录",
      buttonLabel: "添加工作目录",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return store.add(result.filePaths[0]!);
  });

  ipcMain.handle("desktop:workspace:remove", (event, id: unknown) => {
    if (!isTrustedSender(event)) return { ok: false };
    const workspaceId = parseWorkspaceId(id);
    if (!workspaceId) return { ok: false };
    store.remove(workspaceId);
    return { ok: true };
  });

  ipcMain.handle("desktop:workspace:open", async (event, id: unknown, target: unknown) => {
    if (!isTrustedSender(event)) return { ok: false, error: "非法调用来源" };
    const workspaceId = parseWorkspaceId(id);
    if (!workspaceId) return { ok: false, error: "工作目录不存在" };
    const openTarget: WorkspaceOpenTarget = target === "knowledge-base" ? "knowledge-base" : "root";
    try {
      const targetPath = service.resolveTargetPath(workspaceId, openTarget);
      if (openTarget === "knowledge-base") fs.mkdirSync(targetPath, { recursive: true });
      const error = await shell.openPath(targetPath);
      return error ? { ok: false, error } : { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(
    "desktop:workspace:sync",
    async (event, id: unknown, syncOptions: unknown): Promise<WorkspaceSyncResult> => {
      if (!isTrustedSender(event)) return { ok: false, error: "非法调用来源" };
      const workspaceId = parseWorkspaceId(id);
      if (!workspaceId) return { ok: false, error: "无效的工作目录 ID" };
      try {
        const summary = await service.sync(workspaceId, {
          documentIds: parseDocumentIds(syncOptions),
        });
        return { ok: true, summary };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  );
}
