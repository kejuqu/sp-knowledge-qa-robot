import fs from "node:fs";
import path from "node:path";

export interface SyncDocumentItem {
  id: string;
  filename: string;
  sizeBytes: number;
  status: "pending" | "processing" | "ready" | "failed";
  downloadUrl?: string | null;
}

export interface SyncProgress {
  total: number;
  completed: number;
  currentFilename: string;
}

export interface SyncSummary {
  total: number;
  downloaded: number;
  updated: number;
  skipped: number;
  removed: number;
  failed: number;
  errors: Array<{ id: string; filename: string; error: string }>;
  targetDir: string;
}

interface ManifestEntry {
  filename: string;
  sizeBytes: number;
}

interface SyncManifest {
  version: 1;
  documents: Record<string, ManifestEntry>;
}

const MANIFEST_FILE = ".kqa-manifest.json";

function sanitizeFilename(raw: string, fallbackId: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "_")
    .trim();
  return cleaned || `${fallbackId}.bin`;
}

function isAllocatedFilename(base: string, filename: string): boolean {
  if (filename === base) return true;
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  const prefix = `${stem}-`;
  if (!filename.startsWith(prefix) || !filename.endsWith(ext)) return false;
  const counter = filename.slice(prefix.length, filename.length - ext.length);
  return /^\d+$/.test(counter) && Number(counter) >= 2;
}

function allocateFilenames(
  docs: SyncDocumentItem[],
  previous: SyncManifest,
  prune: boolean,
): Map<string, string> {
  const selectedIds = new Set(docs.map((doc) => doc.id));
  const used = new Set(
    prune
      ? []
      : Object.entries(previous.documents)
          .filter(([id]) => !selectedIds.has(id))
          .map(([, entry]) => entry.filename.toLowerCase()),
  );
  const result = new Map<string, string>();
  for (const doc of docs) {
    const base = sanitizeFilename(doc.filename, doc.id);
    const ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    const previousFilename = previous.documents[doc.id]?.filename;
    let candidate =
      !prune &&
      previousFilename &&
      isAllocatedFilename(base, previousFilename) &&
      !used.has(previousFilename.toLowerCase())
        ? previousFilename
        : base;
    let counter = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${stem}-${counter}${ext}`;
      counter += 1;
    }
    used.add(candidate.toLowerCase());
    result.set(doc.id, candidate);
  }
  return result;
}

function readManifest(filePath: string): SyncManifest {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as SyncManifest;
    if (parsed && parsed.version === 1 && parsed.documents && typeof parsed.documents === "object") {
      return parsed;
    }
  } catch {
    // 损坏或缺失的清单视为空，下次全量对齐
  }
  return { version: 1, documents: {} };
}

function writeFileAtomic(filePath: string, data: Uint8Array | string): void {
  const tempPath = `${filePath}.kqa-tmp`;
  fs.writeFileSync(tempPath, data);
  fs.renameSync(tempPath, filePath);
}

function removeQuietly(filePath: string): boolean {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
  } catch {
    // 文件被占用时保留，避免中断整体同步
  }
  return false;
}

function canonicalPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

export async function syncKnowledgeBase(options: {
  workspacePath: string;
  listDocuments: () => Promise<SyncDocumentItem[]>;
  downloadDocument: (downloadUrl: string) => Promise<Uint8Array>;
  onProgress?: (progress: SyncProgress) => void;
  prune?: boolean;
}): Promise<SyncSummary> {
  const { workspacePath, listDocuments, downloadDocument, onProgress, prune = true } = options;
  const targetDir = path.join(workspacePath, "knowledge-base");
  fs.mkdirSync(targetDir, { recursive: true });

  const allDocs = await listDocuments();
  const docs = allDocs.filter((d) => d.status === "ready" && Boolean(d.downloadUrl));
  const manifestPath = path.join(targetDir, MANIFEST_FILE);
  const previous = readManifest(manifestPath);
  const filenames = allocateFilenames(docs, previous, prune);
  const nextManifest: SyncManifest = {
    version: 1,
    documents: prune ? {} : { ...previous.documents },
  };

  const summary: SyncSummary = {
    total: docs.length,
    downloaded: 0,
    updated: 0,
    skipped: 0,
    removed: 0,
    failed: 0,
    errors: [],
    targetDir,
  };

  const activeOldFiles = new Set<string>();
  for (const doc of docs) {
    const old = previous.documents[doc.id];
    if (old) activeOldFiles.add(old.filename);
  }

  let completed = 0;
  const renamedOldFiles = new Set<string>();
  for (const doc of docs) {
    const filename = filenames.get(doc.id)!;
    const targetPath = path.join(targetDir, filename);
    const prev = previous.documents[doc.id];
    try {
      const unchanged =
        prev?.filename === filename &&
        prev.sizeBytes === doc.sizeBytes &&
        fs.existsSync(targetPath) &&
        fs.statSync(targetPath).size === doc.sizeBytes;

      if (unchanged) {
        summary.skipped += 1;
      } else {
        const bytes = await downloadDocument(doc.downloadUrl!);
        writeFileAtomic(targetPath, bytes);
        if (prev) {
          summary.updated += 1;
          if (prev.filename !== filename) renamedOldFiles.add(prev.filename);
        } else {
          summary.downloaded += 1;
        }
      }
      nextManifest.documents[doc.id] = { filename, sizeBytes: doc.sizeBytes };
    } catch (error) {
      summary.failed += 1;
      summary.errors.push({
        id: doc.id,
        filename: doc.filename,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      completed += 1;
      onProgress?.({ total: docs.length, completed, currentFilename: filename });
    }
  }

  const currentPaths = new Set(
    Object.values(nextManifest.documents).map((entry) =>
      canonicalPath(path.join(targetDir, entry.filename)),
    ),
  );
  for (const oldFilename of renamedOldFiles) {
    const oldPath = path.join(targetDir, oldFilename);
    if (!currentPaths.has(canonicalPath(oldPath)) && removeQuietly(oldPath)) {
      summary.removed += 1;
    }
  }

  // 清理服务端已删除（或不再就绪）的受管文档；局部同步保留未选中项
  if (prune) {
    for (const [id, entry] of Object.entries(previous.documents)) {
      if (!nextManifest.documents[id] && !activeOldFiles.has(entry.filename)) {
        if (removeQuietly(path.join(targetDir, entry.filename))) summary.removed += 1;
      }
    }
  }

  writeFileAtomic(manifestPath, JSON.stringify(nextManifest, null, 2));
  return summary;
}
