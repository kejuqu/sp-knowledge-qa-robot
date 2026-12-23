export interface DesktopWorkspace {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  lastSyncedAt?: string;
}

export interface DesktopSyncProgressEvent {
  workspaceId: string;
  progress: {
    total: number;
    completed: number;
    currentFilename: string;
  };
}

export interface DesktopSyncSummary {
  total: number;
  downloaded: number;
  updated: number;
  skipped: number;
  removed: number;
  failed: number;
  errors: Array<{ id: string; filename: string; error: string }>;
  targetDir: string;
}

export type DesktopSyncResult =
  { ok: true; summary: DesktopSyncSummary } | { ok: false; error: string };

export type DesktopChatExportFormat = "docx" | "pdf" | "md" | "txt" | "html" | "xlsx";

export interface DesktopChatExportCitation {
  documentId: string;
  filename: string;
  chunkIndex: number;
  content: string;
  score?: number;
}

export interface DesktopChatExportMessage {
  role: "user" | "assistant";
  content: string;
  citations?: DesktopChatExportCitation[] | null;
}

export interface DesktopChatExportPayload {
  workspaceId: string;
  format: DesktopChatExportFormat;
  fileName: string;
  title: string;
  messages: DesktopChatExportMessage[];
  includeCitations: boolean;
}

export type DesktopChatExportResult =
  { ok: true; filePath: string; fileName: string } | { ok: false; error: string };

export interface DesktopBridge {
  platform: string;
  openDictationSettings?: () => Promise<{ ok: boolean; error?: string }>;
  /** 桌面端日志上报：把错误写入桌面客户端日志文件，便于事后排查。 */
  log?: (level: "info" | "warn" | "error", message: string) => void;
  workspaces: {
    list: () => Promise<DesktopWorkspace[]>;
    pick: () => Promise<DesktopWorkspace | null>;
    remove: (id: string) => Promise<{ ok: boolean }>;
    open: (
      id: string,
      target?: "root" | "knowledge-base",
    ) => Promise<{ ok: boolean; error?: string }>;
    sync: (id: string, options?: { documentIds?: string[] }) => Promise<DesktopSyncResult>;
    onSyncProgress: (callback: (event: DesktopSyncProgressEvent) => void) => () => void;
    exportChat: (payload: DesktopChatExportPayload) => Promise<DesktopChatExportResult>;
    openChatExports: (id: string) => Promise<{ ok: boolean; error?: string }>;
    openChatExportFile: (
      workspaceId: string,
      fileName: string,
    ) => Promise<{ ok: boolean; error?: string }>;
  };
}

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}
