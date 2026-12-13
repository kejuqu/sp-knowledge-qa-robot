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
  | { ok: true; summary: DesktopSyncSummary }
  | { ok: false; error: string };

export interface DesktopBridge {
  platform: string;
  workspaces: {
    list: () => Promise<DesktopWorkspace[]>;
    pick: () => Promise<DesktopWorkspace | null>;
    remove: (id: string) => Promise<{ ok: boolean }>;
    open: (
      id: string,
      target?: "root" | "knowledge-base",
    ) => Promise<{ ok: boolean; error?: string }>;
    sync: (
      id: string,
      options?: { documentIds?: string[] },
    ) => Promise<DesktopSyncResult>;
    onSyncProgress: (callback: (event: DesktopSyncProgressEvent) => void) => () => void;
  };
}

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}
