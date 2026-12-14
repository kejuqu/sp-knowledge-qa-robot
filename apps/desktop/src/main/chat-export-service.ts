import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { shell } from "electron";
import {
  buildDocx,
  buildMarkdown,
  buildPlainText,
  buildStandaloneHtml,
  buildXlsx,
  type ChatExportDocument,
  type ChatExportFormat,
  type ChatExportMessage,
} from "./chat-export-formats";
import type { WorkspaceStore } from "./workspace-store";

export const MAX_EXPORT_MESSAGES = 500;
export const MAX_EXPORT_MESSAGE_CHARS = 100_000;
export const MAX_EXPORT_TOTAL_CHARS = 5_000_000;

const VALID_FORMATS = new Set<ChatExportFormat>(["docx", "pdf", "md", "txt", "html", "xlsx"]);
const MAX_CITATIONS_PER_MESSAGE = 50;

/** Verify the workspace root exists and chat-exports is a real directory directly inside it (never a symlink). */
function ensureVerifiedExportDir(rootPath: string): string {
  const rootStat = fs.lstatSync(rootPath);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("工作目录不存在，请重新添加");
  }
  const realRoot = fs.realpathSync(rootPath);
  const dir = path.join(realRoot, "chat-exports");
  if (fs.existsSync(dir)) {
    const dirStat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory() || fs.realpathSync(dir) !== dir) {
      throw new Error("导出目录无效（不能是符号链接）");
    }
  } else {
    fs.mkdirSync(dir);
  }
  return dir;
}

const FORMAT_EXTENSIONS: Record<ChatExportFormat, string> = {
  docx: ".docx",
  pdf: ".pdf",
  md: ".md",
  txt: ".txt",
  html: ".html",
  xlsx: ".xlsx",
};

export type ChatExportPayload = {
  workspaceId: string;
  format: ChatExportFormat;
  fileName: string;
  title: string;
  messages: ChatExportMessage[];
  includeCitations: boolean;
};

export type ChatExportResult =
  | { ok: true; filePath: string; fileName: string }
  | { ok: false; error: string };

export function sanitizeExportFileName(raw: string): string {
  const base = (raw || "").replace(/\\/g, "/").split("/").pop() ?? "";
  const withoutExt = base.replace(/\.(docx|pdf|md|markdown|txt|html|htm|xlsx)$/i, "");
  const cleaned = withoutExt
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  return cleaned || "chat-export";
}

export function allocateExportPath(dir: string, baseName: string): string {
  const ext = path.extname(baseName);
  const stem = baseName.slice(0, baseName.length - ext.length);
  let candidate = path.join(dir, baseName);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}-${counter}${ext}`);
    counter += 1;
  }
  return candidate;
}

export function validateChatExportPayload(
  payload: ChatExportPayload,
  options?: { workspaceExists?: boolean },
): string | null {
  if (!payload || typeof payload !== "object") return "无效的导出请求";
  if (!VALID_FORMATS.has(payload.format)) return "不支持的导出格式";
  if (typeof payload.fileName !== "string" || !payload.fileName.trim()) return "文件名不能为空";
  if (typeof payload.title !== "string" || payload.title.length > 200) return "标题无效";
  if (typeof payload.workspaceId !== "string" || !payload.workspaceId) return "请选择工作目录";
  if (options?.workspaceExists === false) return "工作目录不存在，请重新添加";
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) return "没有可导出的聊天内容";
  if (payload.messages.length > MAX_EXPORT_MESSAGES) return `最多导出 ${MAX_EXPORT_MESSAGES} 条消息`;

  let totalChars = 0;
  for (const message of payload.messages) {
    if (!message || (message.role !== "user" && message.role !== "assistant") || typeof message.content !== "string") {
      return "消息内容格式无效";
    }
    if (message.content.length > MAX_EXPORT_MESSAGE_CHARS) return "单条消息内容过长，无法导出";
    totalChars += message.content.length;
    if (message.citations != null) {
      if (
        !Array.isArray(message.citations) ||
        message.citations.length > MAX_CITATIONS_PER_MESSAGE
      ) {
        return "引用来源格式无效或数量过多";
      }
      for (const citation of message.citations) {
        if (
          !citation ||
          typeof citation !== "object" ||
          typeof citation.documentId !== "string" ||
          citation.documentId.length > 100 ||
          typeof citation.filename !== "string" ||
          citation.filename.length > 500 ||
          typeof citation.content !== "string" ||
          citation.content.length > MAX_EXPORT_MESSAGE_CHARS
        ) {
          return "引用来源内容无效或过长";
        }
        totalChars += citation.filename.length + citation.content.length;
      }
    }
    if (totalChars > MAX_EXPORT_TOTAL_CHARS) return "会话内容过大，无法导出";
  }
  return null;
}

async function renderExportBytes(
  doc: ChatExportDocument,
  format: ChatExportFormat,
  printPdf: (html: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  switch (format) {
    case "md":
      return Buffer.from(buildMarkdown(doc), "utf8");
    case "txt":
      return Buffer.from(buildPlainText(doc), "utf8");
    case "html":
      return Buffer.from(buildStandaloneHtml(doc), "utf8");
    case "docx":
      return buildDocx(doc);
    case "xlsx":
      return buildXlsx(doc);
    case "pdf":
      return printPdf(buildStandaloneHtml(doc));
  }
}

export function createChatExportService(options: {
  store: WorkspaceStore;
  printPdf: (html: string) => Promise<Uint8Array>;
  now?: () => Date;
  openPath?: (targetPath: string) => Promise<string>;
}) {
  const { store, printPdf, now = () => new Date(), openPath = (p) => shell.openPath(p) } = options;

  return {
    async exportChat(payload: ChatExportPayload): Promise<ChatExportResult> {
      const workspace = store.list().find((w) => w.id === payload?.workspaceId);
      const rootExists = Boolean(workspace && fs.existsSync(workspace.path));
      const validationError = validateChatExportPayload(payload, {
        workspaceExists: rootExists,
      });
      if (validationError || !workspace) {
        return { ok: false, error: validationError ?? "工作目录不存在，请重新添加" };
      }

      const ext = FORMAT_EXTENSIONS[payload.format];
      const fileName = `${sanitizeExportFileName(payload.fileName)}${ext}`;
      const doc: ChatExportDocument = {
        title: payload.title.trim() || "会话导出",
        messages: payload.messages,
        includeCitations: Boolean(payload.includeCitations),
        exportedAt: now().toISOString(),
      };

      let tempPath = "";
      let fd: number | null = null;
      try {
        const bytes = await renderExportBytes(doc, payload.format, printPdf);
        const dir = ensureVerifiedExportDir(workspace.path);
        const targetPath = allocateExportPath(dir, fileName);
        // Unique exclusive temp file ("wx" fails on any pre-existing file/symlink) + atomic rename.
        tempPath = path.join(dir, `.${path.basename(targetPath)}.${randomUUID()}.kqa-tmp`);
        fd = fs.openSync(tempPath, "wx", 0o600);
        fs.writeFileSync(fd, bytes);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tempPath, targetPath);
        return { ok: true, filePath: targetPath, fileName: path.basename(targetPath) };
      } catch (error) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore close failure
          }
        }
        if (tempPath && fs.existsSync(tempPath)) {
          try {
            fs.unlinkSync(tempPath);
          } catch {
            // ignore cleanup failure
          }
        }
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    async openExportDir(workspaceId: string): Promise<{ ok: boolean; error?: string }> {
      const workspace = store.list().find((w) => w.id === workspaceId);
      if (!workspace || !fs.existsSync(workspace.path)) {
        return { ok: false, error: "工作目录不存在，请重新添加" };
      }
      try {
        const dir = ensureVerifiedExportDir(workspace.path);
        const error = await openPath(dir);
        return error ? { ok: false, error } : { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    async openExportFile(
      workspaceId: string,
      fileName: string,
    ): Promise<{ ok: boolean; error?: string }> {
      const workspace = store.list().find((w) => w.id === workspaceId);
      if (!workspace || !fs.existsSync(workspace.path)) {
        return { ok: false, error: "工作目录不存在，请重新添加" };
      }
      if (!fileName || path.basename(fileName) !== fileName || fileName.startsWith(".")) {
        return { ok: false, error: "无效的导出文件名" };
      }
      try {
        const dir = ensureVerifiedExportDir(workspace.path);
        const targetPath = path.join(dir, fileName);
        const stat = fs.lstatSync(targetPath);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          return { ok: false, error: "导出文件不存在" };
        }
        const error = await openPath(targetPath);
        return error ? { ok: false, error } : { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
