import {
  syncKnowledgeBase,
  type SyncDocumentItem,
  type SyncProgress,
  type SyncSummary,
} from "./knowledge-sync";
import type { WorkspaceStore } from "./workspace-store";
import path from "node:path";

export type WorkspaceOpenTarget = "root" | "knowledge-base";

export function createWorkspaceService(options: {
  store: WorkspaceStore;
  webAppUrl: string;
  fetchImpl: (url: string) => Promise<Response>;
  emitProgress: (workspaceId: string, progress: SyncProgress) => void;
}) {
  const { store, webAppUrl, fetchImpl, emitProgress } = options;
  const inflight = new Set<string>();

  function getWorkspace(workspaceId: string) {
    const workspace = store.list().find((w) => w.id === workspaceId);
    if (!workspace) throw new Error("工作目录不存在，请重新添加");
    return workspace;
  }

  return {
    resolveTargetPath(workspaceId: string, target: WorkspaceOpenTarget): string {
      const workspace = getWorkspace(workspaceId);
      if (target === "root") return workspace.path;
      if (target === "knowledge-base") return path.join(workspace.path, "knowledge-base");
      throw new Error("无效的打开目标");
    },

    async sync(
      workspaceId: string,
      syncOptions?: { documentIds?: string[] },
    ): Promise<SyncSummary> {
      const workspace = getWorkspace(workspaceId);
      if (inflight.has(workspaceId)) throw new Error("该目录正在同步中，请稍候");
      const selectedIds = syncOptions?.documentIds ? new Set(syncOptions.documentIds) : null;

      inflight.add(workspaceId);
      try {
        const summary = await syncKnowledgeBase({
          workspacePath: workspace.path,
          listDocuments: async () => {
            const response = await fetchImpl(new URL("/api/documents", webAppUrl).href);
            if (!response.ok) {
              throw new Error(
                response.status === 401 || response.status === 403
                  ? "登录态已失效，请重新登录后再同步"
                  : `获取知识库列表失败 (${response.status})`,
              );
            }
            const docs = (await response.json()) as SyncDocumentItem[];
            return selectedIds ? docs.filter((doc) => selectedIds.has(doc.id)) : docs;
          },
          downloadDocument: async (downloadUrl) => {
            const response = await fetchImpl(new URL(downloadUrl, webAppUrl).href);
            if (!response.ok) throw new Error(`下载文件失败 (${response.status})`);
            return new Uint8Array(await response.arrayBuffer());
          },
          onProgress: (progress) => emitProgress(workspaceId, progress),
          prune: !syncOptions?.documentIds,
        });
        store.markSynced(workspaceId, new Date().toISOString());
        return summary;
      } finally {
        inflight.delete(workspaceId);
      }
    },
  };
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;
