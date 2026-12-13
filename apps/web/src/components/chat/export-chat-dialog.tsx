"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
import { Checkbox } from "@kqa/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@kqa/ui/components/dialog";
import { Input } from "@kqa/ui/components/input";
import { Label } from "@kqa/ui/components/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@kqa/ui/components/select";
import { CheckCircle2, FolderOpen, Loader2 } from "lucide-react";
import { getDesktopBridge } from "@/lib/use-desktop";
import {
  buildDraftExportSnapshot,
  buildExportSnapshot,
  exportChatWithWorkspace,
  formatChatExportError,
  type ExportScope,
} from "@/lib/chat-export";
import { MessageMarkdown } from "@/components/chat/message-markdown";
import type {
  DesktopChatExportFormat,
  DesktopWorkspace,
} from "@/types/desktop";
import type { CitationChunk } from "@/components/documents/document-preview";

interface ExportMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: CitationChunk[] | null;
}

export interface ExportFormValues {
  workspaceId: string;
  format: DesktopChatExportFormat;
  fileName: string;
  scope: ExportScope;
  includeCitations: boolean;
}

const FORMAT_OPTIONS: Array<{ value: DesktopChatExportFormat; label: string }> = [
  { value: "docx", label: "Word (.docx)" },
  { value: "pdf", label: "PDF (.pdf)" },
  { value: "md", label: "Markdown (.md)" },
  { value: "txt", label: "TXT (.txt)" },
  { value: "html", label: "HTML (.html)" },
  { value: "xlsx", label: "Excel (.xlsx)" },
];

const EXTENSIONS: Record<DesktopChatExportFormat, string> = {
  docx: ".docx",
  pdf: ".pdf",
  md: ".md",
  txt: ".txt",
  html: ".html",
  xlsx: ".xlsx",
};

export function stripExportExtension(fileName: string): string {
  return fileName.replace(/\.(docx|pdf|md|markdown|txt|html|htm|xlsx)$/i, "");
}

export function ExportOptionsForm({
  initialFormat = "docx",
  initialFileName,
  initialAnswerId,
  hasDraft = false,
  workspaces,
  exporting,
  onSubmit,
}: {
  initialFormat?: DesktopChatExportFormat;
  initialFileName: string;
  initialAnswerId?: string;
  hasDraft?: boolean;
  workspaces: DesktopWorkspace[];
  exporting: boolean;
  onSubmit: (values: ExportFormValues) => void;
}) {
  const { t } = useI18n();
  const [format, setFormat] = useState<DesktopChatExportFormat>(initialFormat);
  const [scope, setScope] = useState<ExportScope>("conversation");
  const [includeCitations, setIncludeCitations] = useState(true);
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? "");
  const [fileName, setFileName] = useState(stripExportExtension(initialFileName));

  useEffect(() => {
    if (!workspaceId && workspaces[0]?.id) setWorkspaceId(workspaces[0].id);
  }, [workspaceId, workspaces]);

  return (
    <div className="space-y-4 py-2">
      <div className="space-y-1.5">
        <Label>{t("保存格式")}</Label>
        <Select value={format} onValueChange={(value) => setFormat(value as DesktopChatExportFormat)} disabled={exporting}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FORMAT_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {!hasDraft && (
        <div className="space-y-1.5">
          <Label>{t("导出范围")}</Label>
          <Select value={scope} onValueChange={(value) => setScope(value as ExportScope)} disabled={exporting}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="conversation">{t("整个会话")}</SelectItem>
              {initialAnswerId && <SelectItem value="answer">{t("当前这条回答")}</SelectItem>}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="space-y-1.5">
        <Label>{t("目标工作目录")}</Label>
        {workspaces.length > 0 ? (
          <Select value={workspaceId} onValueChange={setWorkspaceId} disabled={exporting}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {workspaces.map((workspace) => (
                <SelectItem key={workspace.id} value={workspace.id}>
                  {workspace.name}（{workspace.path}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            {t("尚未添加工作目录，确认导出时将引导你选择本机文件夹。")}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="export-file-name">{t("文件名")}</Label>
        <div className="flex items-center gap-2">
          <Input
            id="export-file-name"
            value={fileName}
            onChange={(event) => setFileName(event.target.value)}
            disabled={exporting}
            maxLength={120}
          />
          <span className="shrink-0 text-xs text-muted-foreground">{EXTENSIONS[format]}</span>
        </div>
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <Checkbox
          checked={includeCitations}
          onCheckedChange={(checked) => setIncludeCitations(checked === true)}
          disabled={exporting}
        />
        {t("附带引用来源")}
      </label>

      <DialogFooter className="pt-2">
        <Button
          type="button"
          disabled={exporting || !fileName.trim()}
          onClick={() =>
            onSubmit({
              workspaceId,
              format,
              fileName: fileName.trim(),
              scope,
              includeCitations,
            })
          }
        >
          {exporting && <Loader2 data-icon="inline-start" className="animate-spin" />}
          {exporting ? t("正在导出…") : t("确认导出")}
        </Button>
      </DialogFooter>
    </div>
  );
}

export function ExportChatDialog({
  open,
  onOpenChange,
  conversationId,
  initialAnswerId,
  initialFormat = "docx",
  initialTitle,
  draft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string | null;
  initialAnswerId?: string;
  initialFormat?: DesktopChatExportFormat;
  initialTitle?: string;
  draft?: string;
}) {
  const { t } = useI18n();
  const bridge = getDesktopBridge();
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{ fileName: string; filePath: string; workspaceId: string } | null>(null);
  const [workspaces, setWorkspaces] = useState<DesktopWorkspace[]>([]);

  const { data: history = [] } = useQuery<ExportMessage[]>({
    queryKey: ["messages", conversationId],
    queryFn: () =>
      fetch(`/api/conversations/${conversationId}/messages`).then(async (r) => {
        if (!r.ok) throw new Error(t("加载对话失败"));
        return r.json();
      }),
    enabled: open && Boolean(conversationId),
  });

  useEffect(() => {
    if (!open) return;
    setError("");
    setSaved(null);
    void bridge?.workspaces.list().then(setWorkspaces).catch((err) => setError(String(err)));
  }, [open, bridge]);

  const preview = useMemo(
    () =>
      draft
        ? buildDraftExportSnapshot(draft, history, {
            includeCitations: true,
            fallbackTitle: initialTitle,
          })
        : buildExportSnapshot(history, {
            scope: initialAnswerId ? "answer" : "conversation",
            targetMessageId: initialAnswerId,
            includeCitations: true,
          }),
    [draft, history, initialAnswerId, initialTitle],
  );

  async function handleSubmit(values: ExportFormValues) {
    if (!bridge || exporting) return;
    const snapshot = draft
      ? buildDraftExportSnapshot(draft, history, {
          includeCitations: values.includeCitations,
          fallbackTitle: initialTitle,
        })
      : buildExportSnapshot(history, {
          scope: values.scope,
          targetMessageId: initialAnswerId,
          includeCitations: values.includeCitations,
        });
    if (snapshot.messages.length === 0) {
      setError(t("当前会话还没有可导出的内容。"));
      return;
    }
    setExporting(true);
    setError("");
    try {
      const outcome = await exportChatWithWorkspace(
        {
          pickWorkspace: async () => {
            const picked = await bridge.workspaces.pick();
            if (picked) {
              setWorkspaces((prev) => (prev.some((w) => w.id === picked.id) ? prev : [...prev, picked]));
            }
            return picked;
          },
          exportChat: (payload) => bridge.workspaces.exportChat(payload),
        },
        {
          workspaceId: values.workspaceId,
          format: values.format,
          fileName: values.fileName,
          title: initialTitle?.trim() || snapshot.title,
          messages: snapshot.messages,
          includeCitations: values.includeCitations,
        },
      );
      if (outcome.cancelled) return;
      const result = outcome.result!;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSaved({ fileName: result.fileName, filePath: result.filePath, workspaceId: outcome.pickedWorkspace?.id ?? values.workspaceId });
    } catch (err) {
      setError(t(formatChatExportError(err)));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!exporting ? onOpenChange(next) : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("导出到工作空间")}</DialogTitle>
          <DialogDescription>
            {t("将聊天内容保存为本地文件，默认存入 chat-exports 目录。")}
          </DialogDescription>
        </DialogHeader>

        {saved ? (
          <div className="space-y-3 py-2">
            <div className="flex items-start gap-2.5 rounded-lg border border-primary/30 bg-primary/5 p-3">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <p className="text-sm font-medium">{t("导出成功：{p0}", { p0: saved.fileName })}</p>
                <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{saved.filePath}</p>
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => void bridge?.workspaces.openChatExports(saved.workspaceId)}
              >
                <FolderOpen data-icon="inline-start" />
                {t("打开导出目录")}
              </Button>
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t("完成")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            {error && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </p>
            )}
            {draft && (
              <div className="max-h-44 overflow-y-auto rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
                <MessageMarkdown content={draft} />
              </div>
            )}
            {open && (
              <ExportOptionsForm
                key={`${initialFormat}-${initialAnswerId ?? "all"}-${draft ? "draft" : "raw"}`}
                initialFormat={initialFormat}
                initialFileName={initialTitle?.trim() || preview.title}
                initialAnswerId={initialAnswerId}
                hasDraft={Boolean(draft)}
                workspaces={workspaces}
                exporting={exporting}
                onSubmit={(values) => void handleSubmit(values)}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
