import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface WorkspaceDirectory {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  lastSyncedAt?: string;
}

function readWorkspaces(filePath: string): WorkspaceDirectory[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WorkspaceDirectory =>
        item && typeof item.id === "string" && typeof item.path === "string",
    );
  } catch {
    return [];
  }
}

function writeWorkspaces(filePath: string, workspaces: WorkspaceDirectory[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(workspaces, null, 2), "utf8");
  fs.renameSync(tempFile, filePath);
}

export function createWorkspaceStore(filePath: string) {
  return {
    list(): WorkspaceDirectory[] {
      return readWorkspaces(filePath);
    },
    add(directoryPath: string): WorkspaceDirectory {
      const resolved = fs.realpathSync(directoryPath);
      if (!fs.statSync(resolved).isDirectory()) {
        throw new Error("所选路径不是文件夹");
      }
      const workspaces = readWorkspaces(filePath);
      const existing = workspaces.find((w) => w.path === resolved);
      if (existing) return existing;
      const workspace: WorkspaceDirectory = {
        id: randomUUID(),
        name: path.basename(resolved),
        path: resolved,
        addedAt: new Date().toISOString(),
      };
      writeWorkspaces(filePath, [...workspaces, workspace]);
      return workspace;
    },
    remove(id: string): void {
      writeWorkspaces(
        filePath,
        readWorkspaces(filePath).filter((w) => w.id !== id),
      );
    },
    markSynced(id: string, syncedAt: string): void {
      writeWorkspaces(
        filePath,
        readWorkspaces(filePath).map((w) => (w.id === id ? { ...w, lastSyncedAt: syncedAt } : w)),
      );
    },
  };
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;
