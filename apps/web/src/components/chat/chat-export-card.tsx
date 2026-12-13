"use client";

import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
import { FileOutput, X } from "lucide-react";
import { TooltipHint } from "@kqa/ui/components/tooltip";
import type { DesktopChatExportFormat } from "@/types/desktop";
import { MessageMarkdown } from "@/components/chat/message-markdown";

const FORMAT_LABELS: Record<DesktopChatExportFormat, string> = {
  docx: "Word (.docx)",
  pdf: "PDF (.pdf)",
  md: "Markdown (.md)",
  txt: "TXT (.txt)",
  html: "HTML (.html)",
  xlsx: "Excel (.xlsx)",
};

export function ChatExportCard({
  format,
  title,
  draft,
  onOpenDialog,
  onDismiss,
}: {
  format: DesktopChatExportFormat;
  title?: string;
  draft?: string;
  onOpenDialog: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="mx-auto mb-4 w-full max-w-3xl rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <FileOutput className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{t("准备导出当前会话到工作空间")}</p>
          <p className="truncate text-xs text-muted-foreground">
            {t("格式：{p0}", { p0: FORMAT_LABELS[format] })}
            {title ? ` · ${title}` : ""}
            {draft ? ` · ${t("AI 整理稿")}` : ""}
          </p>
        </div>
        <Button type="button" size="sm" onClick={onOpenDialog}>
          {t("确认导出")}
        </Button>
        <TooltipHint content={t("取消")}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground"
            onClick={onDismiss}
            aria-label={t("取消")}
          >
            <X className="size-4" />
          </Button>
        </TooltipHint>
      </div>
      {draft && (
        <div className="mt-3 max-h-64 overflow-y-auto rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <MessageMarkdown content={draft} />
        </div>
      )}
    </div>
  );
}
