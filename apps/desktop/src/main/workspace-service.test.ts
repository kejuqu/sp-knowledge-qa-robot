import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceStore } from "./workspace-store";
import { createWorkspaceService } from "./workspace-service";

describe("createWorkspaceService", () => {
  let root: string;
  let workspaceDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-ws-svc-"));
    workspaceDir = path.join(root, "my-workspace");
    fs.mkdirSync(workspaceDir);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("通过注入的会话 fetch 拉取文档列表与原始文件，并记录同步时间", async () => {
    const store = createWorkspaceStore(path.join(root, "workspaces.json"));
    const workspace = store.add(workspaceDir);
    const progressEvents: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === "http://app.lvh.me:3100/api/documents") {
        return Response.json([
          {
            id: "d1",
            filename: "业务流程.pdf",
            sizeBytes: 3,
            status: "ready",
            downloadUrl: "/api/documents/d1/content?download=1",
          },
        ]);
      }
      if (url === "http://app.lvh.me:3100/api/documents/d1/content?download=1") {
        return new Response(new Uint8Array([1, 2, 3]));
      }
      return new Response("not found", { status: 404 });
    });

    const service = createWorkspaceService({
      store,
      webAppUrl: "http://app.lvh.me:3100",
      fetchImpl,
      emitProgress: (_id, p) => progressEvents.push(`${p.completed}/${p.total}`),
    });

    const summary = await service.sync(workspace.id);
    expect(summary.downloaded).toBe(1);
    expect(progressEvents).toEqual(["1/1"]);
    expect(fs.readFileSync(path.join(workspaceDir, "knowledge-base", "业务流程.pdf"))).toEqual(
      Buffer.from([1, 2, 3]),
    );
    expect(store.list()[0]?.lastSyncedAt).toBeTruthy();
  });

  it("同一目录同步进行中拒绝重复触发，未知目录报错", async () => {
    const store = createWorkspaceStore(path.join(root, "workspaces.json"));
    const workspace = store.add(workspaceDir);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const service = createWorkspaceService({
      store,
      webAppUrl: "http://app.lvh.me:3100",
      fetchImpl: async () => {
        await gate;
        return Response.json([]);
      },
      emitProgress: () => {},
    });

    await expect(service.sync("unknown")).rejects.toThrow("工作目录不存在");
    const first = service.sync(workspace.id);
    await expect(service.sync(workspace.id)).rejects.toThrow("正在同步");
    release();
    await first;
  });

  it("传入 documentIds 时仅同步选中的知识库文档", async () => {
    const store = createWorkspaceStore(path.join(root, "workspaces.json"));
    const workspace = store.add(workspaceDir);
    const requestedUrls: string[] = [];
    const service = createWorkspaceService({
      store,
      webAppUrl: "http://app.lvh.me:3100",
      fetchImpl: async (url: string) => {
        requestedUrls.push(url);
        if (url === "http://app.lvh.me:3100/api/documents") {
          return Response.json([
            { id: "d1", filename: "一.pdf", sizeBytes: 2, status: "ready", downloadUrl: "/api/documents/d1/content?download=1" },
            { id: "d2", filename: "二.pdf", sizeBytes: 2, status: "ready", downloadUrl: "/api/documents/d2/content?download=1" },
          ]);
        }
        return new Response(new Uint8Array([1, 2]));
      },
      emitProgress: () => {},
    });

    const summary = await service.sync(workspace.id, { documentIds: ["d2"] });
    expect(summary.total).toBe(1);
    expect(summary.downloaded).toBe(1);
    expect(fs.existsSync(path.join(workspaceDir, "knowledge-base", "一.pdf"))).toBe(false);
    expect(fs.existsSync(path.join(workspaceDir, "knowledge-base", "二.pdf"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("/d1/content"))).toBe(false);
  });

  it("解析工作目录根路径与 knowledge-base 子目录，拒绝未知目标", () => {
    const store = createWorkspaceStore(path.join(root, "workspaces.json"));
    const workspace = store.add(workspaceDir);
    const service = createWorkspaceService({
      store,
      webAppUrl: "http://app.lvh.me:3100",
      fetchImpl: async () => Response.json([]),
      emitProgress: () => {},
    });

    expect(service.resolveTargetPath(workspace.id, "root")).toBe(workspace.path);
    expect(service.resolveTargetPath(workspace.id, "knowledge-base")).toBe(
      path.join(workspace.path, "knowledge-base"),
    );
    expect(() =>
      service.resolveTargetPath(workspace.id, "../outside" as unknown as "root"),
    ).toThrow();
  });
});
