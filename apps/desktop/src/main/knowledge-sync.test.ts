import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncKnowledgeBase, type SyncDocumentItem } from "./knowledge-sync";

function makeDoc(overrides: Partial<SyncDocumentItem> = {}): SyncDocumentItem {
  const id = overrides.id ?? "doc-1";
  return {
    id,
    filename: "研发规范.pdf",
    sizeBytes: 2,
    status: "ready",
    downloadUrl: `/api/documents/${id}/content?download=1`,
    ...overrides,
  };
}

describe("syncKnowledgeBase", () => {
  let workspace: string;
  let targetDir: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kqa-sync-"));
    targetDir = path.join(workspace, "knowledge-base");
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it("将就绪文档的原始字节写入 knowledge-base 子目录，跳过未就绪或无下载地址的文档", async () => {
    const bytes = new TextEncoder().encode("PDF!");
    const downloadDocument = vi.fn(async () => bytes);
    const docs = [
      makeDoc(),
      makeDoc({ id: "doc-2", filename: "处理中.pdf", status: "processing" }),
      makeDoc({ id: "doc-3", filename: "旧文档.pdf", downloadUrl: null }),
    ];
    const progress: string[] = [];

    const summary = await syncKnowledgeBase({
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
      onProgress: (p) => progress.push(`${p.completed}/${p.total}`),
    });

    expect(summary).toMatchObject({ total: 1, downloaded: 1, updated: 0, skipped: 0, failed: 0 });
    expect(fs.readFileSync(path.join(targetDir, "研发规范.pdf"))).toEqual(Buffer.from(bytes));
    expect(downloadDocument).toHaveBeenCalledTimes(1);
    expect(progress).toEqual(["1/1"]);
  });

  it("防止路径穿越，并为同名文档生成不冲突的文件名", async () => {
    const docs = [
      makeDoc({ id: "a", filename: "../../etc/evil.pdf" }),
      makeDoc({ id: "b", filename: "手册.md" }),
      makeDoc({ id: "c", filename: "手册.md" }),
    ];
    const summary = await syncKnowledgeBase({
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument: async () => new Uint8Array([1, 2, 3]),
    });

    expect(summary.downloaded).toBe(3);
    expect(fs.existsSync(path.join(workspace, "etc"))).toBe(false);
    const files = fs.readdirSync(targetDir).sort();
    expect(files).toContain("evil.pdf");
    expect(files).toContain("手册.md");
    expect(files).toContain("手册-2.md");
  });

  it("二次同步时未变更文档跳过下载，内容变化的文档重新下载，服务端删除的文档清理本地文件", async () => {
    let docs = [makeDoc(), makeDoc({ id: "doc-2", filename: "旧文件.txt", sizeBytes: 2 })];
    const downloadDocument = vi.fn(async (url: string) =>
      new TextEncoder().encode(url.includes("doc-2") ? "hi" : "v1"),
    );
    const options = {
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    };

    await syncKnowledgeBase(options);
    downloadDocument.mockClear();

    const second = await syncKnowledgeBase(options);
    expect(second).toMatchObject({ downloaded: 0, updated: 0, skipped: 2, removed: 0 });
    expect(downloadDocument).not.toHaveBeenCalled();

    docs = [
      makeDoc({ sizeBytes: 5, downloadUrl: "/api/documents/doc-1/content?download=1&v=2" }),
      makeDoc({ id: "doc-3", filename: "新增.pdf", sizeBytes: 3 }),
    ];
    const third = await syncKnowledgeBase(options);
    expect(third).toMatchObject({ downloaded: 1, updated: 1, skipped: 0, removed: 1 });
    expect(fs.existsSync(path.join(targetDir, "旧文件.txt"))).toBe(false);
    expect(fs.existsSync(path.join(targetDir, "新增.pdf"))).toBe(true);
  });

  it("局部同步保留未选中文档，默认全量同步仍清理未列出文档", async () => {
    let docs = [
      makeDoc({ id: "doc-1", filename: "制度A.pdf" }),
      makeDoc({ id: "doc-2", filename: "制度B.pdf" }),
    ];
    let doc1Bytes = new Uint8Array([1, 2]);
    const downloadDocument = vi.fn(async (url: string) =>
      url.includes("doc-2") ? new Uint8Array([3, 4]) : doc1Bytes,
    );
    const options = {
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    };

    await syncKnowledgeBase(options);
    doc1Bytes = new Uint8Array([5, 6, 7, 8]);
    docs = [makeDoc({ id: "doc-1", filename: "制度A.pdf", sizeBytes: 4 })];

    await syncKnowledgeBase({ ...options, prune: false });

    expect(fs.readFileSync(path.join(targetDir, "制度A.pdf"))).toEqual(Buffer.from([5, 6, 7, 8]));
    expect(fs.existsSync(path.join(targetDir, "制度B.pdf"))).toBe(true);
    let manifest = JSON.parse(fs.readFileSync(path.join(targetDir, ".kqa-manifest.json"), "utf8"));
    expect(manifest.documents).toEqual({
      "doc-1": { filename: "制度A.pdf", sizeBytes: 4 },
      "doc-2": { filename: "制度B.pdf", sizeBytes: 2 },
    });

    await syncKnowledgeBase(options);

    expect(fs.existsSync(path.join(targetDir, "制度B.pdf"))).toBe(false);
    manifest = JSON.parse(fs.readFileSync(path.join(targetDir, ".kqa-manifest.json"), "utf8"));
    expect(manifest.documents).toEqual({
      "doc-1": { filename: "制度A.pdf", sizeBytes: 4 },
    });
  });

  it("局部同步同名文档时保留去重文件名，不覆盖未选中文档", async () => {
    let docs = [
      makeDoc({ id: "doc-1", filename: "制度.pdf" }),
      makeDoc({ id: "doc-2", filename: "制度.pdf" }),
    ];
    let doc2Bytes = new Uint8Array([3, 4]);
    const downloadDocument = vi.fn(async (url: string) =>
      url.includes("doc-2") ? doc2Bytes : new Uint8Array([1, 2]),
    );
    const options = {
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    };

    await syncKnowledgeBase(options);
    doc2Bytes = new Uint8Array([5, 6, 7, 8]);
    docs = [makeDoc({ id: "doc-2", filename: "制度.pdf", sizeBytes: 4 })];

    await syncKnowledgeBase({ ...options, prune: false });

    expect(fs.readFileSync(path.join(targetDir, "制度.pdf"))).toEqual(Buffer.from([1, 2]));
    expect(fs.readFileSync(path.join(targetDir, "制度-2.pdf"))).toEqual(Buffer.from([5, 6, 7, 8]));
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, ".kqa-manifest.json"), "utf8"));
    expect(manifest.documents).toEqual({
      "doc-1": { filename: "制度.pdf", sizeBytes: 2 },
      "doc-2": { filename: "制度-2.pdf", sizeBytes: 4 },
    });
  });

  it("局部同步重命名文档下载失败时保留旧文件与清单", async () => {
    let docs = [makeDoc({ id: "doc-1", filename: "旧制度.pdf" })];
    let failDownload = false;
    const downloadDocument = vi.fn(async () => {
      if (failDownload) throw new Error("网络超时");
      return new Uint8Array([1, 2]);
    });
    const options = {
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    };

    await syncKnowledgeBase(options);
    docs = [makeDoc({ id: "doc-1", filename: "新制度.pdf", sizeBytes: 4 })];
    failDownload = true;

    const summary = await syncKnowledgeBase({ ...options, prune: false });

    expect(summary.failed).toBe(1);
    expect(fs.readFileSync(path.join(targetDir, "旧制度.pdf"))).toEqual(Buffer.from([1, 2]));
    expect(fs.existsSync(path.join(targetDir, "新制度.pdf"))).toBe(false);
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, ".kqa-manifest.json"), "utf8"));
    expect(manifest.documents).toEqual({
      "doc-1": { filename: "旧制度.pdf", sizeBytes: 2 },
    });
  });

  it("同步交换文件名时保留两篇文档的新内容", async () => {
    let docs = [
      makeDoc({ id: "doc-a", filename: "a.pdf" }),
      makeDoc({ id: "doc-b", filename: "b.pdf" }),
    ];
    let swapped = false;
    const downloadDocument = vi.fn(async (url: string) => {
      if (url.includes("doc-a")) {
        return swapped ? new Uint8Array([5, 6, 7, 8]) : new Uint8Array([1, 2]);
      }
      return swapped ? new Uint8Array([9, 10, 11, 12]) : new Uint8Array([3, 4]);
    });
    const options = {
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    };

    await syncKnowledgeBase(options);
    swapped = true;
    docs = [
      makeDoc({ id: "doc-a", filename: "b.pdf", sizeBytes: 4 }),
      makeDoc({ id: "doc-b", filename: "a.pdf", sizeBytes: 4 }),
    ];

    const summary = await syncKnowledgeBase(options);

    expect(summary).toMatchObject({ updated: 2, failed: 0 });
    expect(fs.readFileSync(path.join(targetDir, "a.pdf"))).toEqual(Buffer.from([9, 10, 11, 12]));
    expect(fs.readFileSync(path.join(targetDir, "b.pdf"))).toEqual(Buffer.from([5, 6, 7, 8]));
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, ".kqa-manifest.json"), "utf8"));
    expect(manifest.documents).toEqual({
      "doc-a": { filename: "b.pdf", sizeBytes: 4 },
      "doc-b": { filename: "a.pdf", sizeBytes: 4 },
    });
  });

  it("单篇下载失败时记录错误并继续同步其余文档，失败项下次会重试", async () => {
    const docs = [makeDoc({ id: "bad", filename: "坏文件.pdf" }), makeDoc({ id: "good", filename: "好文件.pdf" })];
    let failBad = true;
    const downloadDocument = vi.fn(async (url: string) => {
      if (url.includes("bad") && failBad) {
        failBad = false;
        throw new Error("网络超时");
      }
      return new Uint8Array([1, 2]);
    });

    const first = await syncKnowledgeBase({
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    });
    expect(first).toMatchObject({ total: 2, downloaded: 1, failed: 1 });
    expect(first.errors[0]).toMatchObject({ id: "bad", error: "网络超时" });
    expect(fs.existsSync(path.join(targetDir, "好文件.pdf"))).toBe(true);

    const retry = await syncKnowledgeBase({
      workspacePath: workspace,
      listDocuments: async () => docs,
      downloadDocument,
    });
    expect(retry).toMatchObject({ downloaded: 1, skipped: 1, failed: 0 });
    expect(fs.existsSync(path.join(targetDir, "坏文件.pdf"))).toBe(true);
  });
});
