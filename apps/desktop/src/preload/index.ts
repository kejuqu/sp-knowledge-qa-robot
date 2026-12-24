import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { SyncProgress, SyncSummary } from "../main/knowledge-sync";
import type { WorkspaceDirectory } from "../main/workspace-store";
import type { ChatExportPayload, ChatExportResult } from "../main/chat-export-service";
import type {
  WorkspaceOpenTarget,
  WorkspaceSyncProgressEvent,
  WorkspaceSyncResult,
} from "../main/workspace-ipc";

// 沙箱 preload 不支持 require 任何本地文件，必须与 workspace-protocol.ts 保持一致的字符串字面量
const WORKSPACE_SYNC_PROGRESS_CHANNEL = "desktop:workspace:sync-progress";

export interface DesktopBridge {
  platform: NodeJS.Platform;
  getInfo: () => Promise<{ platform: NodeJS.Platform; version: string } | null>;
  openBrowserLogin: (nextPath: string) => Promise<{ ok: boolean; error?: string }>;
  openDictationSettings: () => Promise<{ ok: boolean; error?: string }>;
  onDeepLink: (callback: (url: string) => void) => () => void;
  /** 向主进程日志文件写入一行（仅桌面端有效），用于把聊天请求等错误写入桌面日志。 */
  log: (level: "info" | "warn" | "error", message: string) => void;
  workspaces: {
    list: () => Promise<WorkspaceDirectory[]>;
    pick: () => Promise<WorkspaceDirectory | null>;
    remove: (id: string) => Promise<{ ok: boolean }>;
    open: (id: string, target?: WorkspaceOpenTarget) => Promise<{ ok: boolean; error?: string }>;
    sync: (id: string, options?: { documentIds?: string[] }) => Promise<WorkspaceSyncResult>;
    onSyncProgress: (callback: (event: WorkspaceSyncProgressEvent) => void) => () => void;
    exportChat: (payload: ChatExportPayload) => Promise<ChatExportResult>;
    openChatExports: (id: string) => Promise<{ ok: boolean; error?: string }>;
    openChatExportFile: (
      workspaceId: string,
      fileName: string,
    ) => Promise<{ ok: boolean; error?: string }>;
  };
}

const bridge: DesktopBridge = {
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke("desktop:get-info"),
  openBrowserLogin: (nextPath: string) =>
    ipcRenderer.invoke("desktop:open-browser-login", nextPath),
  openDictationSettings: () => ipcRenderer.invoke("desktop:open-dictation-settings"),
  onDeepLink: (callback) => {
    const listener = (_event: IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on("deeplink:received", listener);
    return () => ipcRenderer.removeListener("deeplink:received", listener);
  },
  log: (level, message) => ipcRenderer.send("desktop:log", level, message),
  workspaces: {
    list: () => ipcRenderer.invoke("desktop:workspace:list"),
    pick: () => ipcRenderer.invoke("desktop:workspace:pick"),
    remove: (id: string) => ipcRenderer.invoke("desktop:workspace:remove", id),
    open: (id: string, target?: WorkspaceOpenTarget) =>
      ipcRenderer.invoke("desktop:workspace:open", id, target),
    sync: (id: string, options?: { documentIds?: string[] }) =>
      ipcRenderer.invoke("desktop:workspace:sync", id, options),
    onSyncProgress: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: WorkspaceSyncProgressEvent) =>
        callback(payload);
      ipcRenderer.on(WORKSPACE_SYNC_PROGRESS_CHANNEL, listener);
      return () => ipcRenderer.removeListener(WORKSPACE_SYNC_PROGRESS_CHANNEL, listener);
    },
    exportChat: (payload) => ipcRenderer.invoke("desktop:workspace:export-chat", payload),
    openChatExports: (id) => ipcRenderer.invoke("desktop:workspace:open-chat-exports", id),
    openChatExportFile: (workspaceId, fileName) =>
      ipcRenderer.invoke("desktop:workspace:open-chat-export-file", workspaceId, fileName),
  },
};

export type {
  ChatExportPayload,
  ChatExportResult,
  SyncProgress,
  SyncSummary,
  WorkspaceDirectory,
  WorkspaceSyncProgressEvent,
  WorkspaceSyncResult,
};
contextBridge.exposeInMainWorld("desktop", bridge);
