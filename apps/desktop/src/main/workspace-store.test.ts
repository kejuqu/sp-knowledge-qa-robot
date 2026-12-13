import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkspaceStore } from "./workspace-store";

describe("createWorkspaceStore", () => {
  let root: string;
  let storeFile: string;
  let dirA: string;
  let dirB: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-ws-store-"));
    storeFile = path.join(root, "config", "workspaces.json");
    dirA = path.join(root, "alpha");
    dirB = path.join(root, "beta");
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("配置文件不存在时返回空列表", () => {
    const store = createWorkspaceStore(storeFile);
    expect(store.list()).toEqual([]);
  });

  it("添加目录后持久化，重新加载仍能读取，重复路径自动去重", () => {
    const store = createWorkspaceStore(storeFile);
    const added = store.add(dirA);
    expect(added.name).toBe("alpha");
    expect(added.path).toBe(fs.realpathSync(dirA));

    store.add(dirA);
    store.add(dirB);
    expect(store.list()).toHaveLength(2);

    const reloaded = createWorkspaceStore(storeFile).list();
    expect(reloaded.map((w) => w.name)).toEqual(["alpha", "beta"]);
  });

  it("拒绝不存在的路径或普通文件", () => {
    const store = createWorkspaceStore(storeFile);
    expect(() => store.add(path.join(root, "missing"))).toThrow();
    const filePath = path.join(root, "note.txt");
    fs.writeFileSync(filePath, "hi");
    expect(() => store.add(filePath)).toThrow();
    expect(store.list()).toEqual([]);
  });

  it("移除目录仅删除配置记录，不删除磁盘上的文件夹", () => {
    const store = createWorkspaceStore(storeFile);
    const added = store.add(dirA);
    store.remove(added.id);
    expect(store.list()).toEqual([]);
    expect(fs.existsSync(dirA)).toBe(true);
  });

  it("记录最近同步时间", () => {
    const store = createWorkspaceStore(storeFile);
    const added = store.add(dirA);
    store.markSynced(added.id, "2026-12-13T08:00:00.000Z");
    expect(store.list()[0]?.lastSyncedAt).toBe("2026-12-13T08:00:00.000Z");
  });
});
