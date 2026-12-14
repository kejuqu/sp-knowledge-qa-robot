import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("preload sandbox boundary", () => {
  it("沙箱 preload 只允许运行时导入 electron，其余跨文件引用必须为 import type", () => {
    const source = fs.readFileSync(path.join(__dirname, "index.ts"), "utf8");
    const runtimeImports = [...source.matchAll(/^import\s+(?!type\b)([\s\S]*?);/gm)].map(
      (m) => m[1],
    );
    expect(runtimeImports.length).toBeGreaterThan(0);
    for (const statement of runtimeImports) {
      expect(statement).toContain('from "electron"');
    }
  });

  it("进度推送通道与主进程 workspace-protocol 保持一致", async () => {
    const { WORKSPACE_SYNC_PROGRESS_CHANNEL } = await import("../main/workspace-protocol");
    const source = fs.readFileSync(path.join(__dirname, "index.ts"), "utf8");
    expect(source).toContain(`"${WORKSPACE_SYNC_PROGRESS_CHANNEL}"`);
  });

  it("暴露聊天导出与打开导出目录桥接方法", () => {
    const source = fs.readFileSync(path.join(__dirname, "index.ts"), "utf8");
    expect(source).toContain('ipcRenderer.invoke("desktop:workspace:export-chat", payload)');
    expect(source).toContain('ipcRenderer.invoke("desktop:workspace:open-chat-exports", id)');
    expect(source).toContain('ipcRenderer.invoke("desktop:workspace:open-chat-export-file", workspaceId, fileName)');
  });
});
