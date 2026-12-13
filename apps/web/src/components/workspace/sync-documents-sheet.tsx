"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
import { Checkbox } from "@kqa/ui/components/checkbox";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@kqa/ui/components/sheet";
import { Skeleton } from "@kqa/ui/components/skeleton";
import { FileText, Loader2, RefreshCw } from "lucide-react";
import type { DocumentItem } from "@/components/documents/document-list";

interface SyncDocumentsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceName: string;
  syncing: boolean;
  onConfirm: (documentIds: string[]) => void;
}

export function SyncDocumentsSheet({
  open,
  onOpenChange,
  workspaceName,
  syncing,
  onConfirm,
}: SyncDocumentsSheetProps) {
  const { t, locale } = useI18n();
  const [manualSelection, setManualSelection] = useState<Set<string> | null>(null);
  const { data: docs = [], isLoading } = useQuery<DocumentItem[]>({
    queryKey: ["documents"],
    queryFn: () => fetch("/api/documents").then((r) => r.json()),
    enabled: open,
  });

  const readyDocs = docs.filter((d) => d.status === "ready" && d.downloadUrl);
  const allReadyIds = readyDocs.map((d) => d.id);
  const selectedIds = manualSelection ?? new Set(allReadyIds);
  const selectedCount = allReadyIds.filter((id) => selectedIds.has(id)).length;
  const allChecked = allReadyIds.length > 0 && selectedCount === allReadyIds.length;
  const partiallyChecked = selectedCount > 0 && !allChecked;

  function handleOpenChange(next: boolean) {
    if (!next) setManualSelection(null);
    onOpenChange(next);
  }

  function toggleAll() {
    setManualSelection(allChecked ? new Set() : new Set(allReadyIds));
  }

  function toggleOne(id: string) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setManualSelection(next);
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-md" aria-describedby="sync-docs-desc">
        <SheetHeader className="border-b border-border/60 p-5">
          <SheetTitle>{t("选择知识库同步工作空间")}</SheetTitle>
          <SheetDescription id="sync-docs-desc">
            {t("勾选要同步到「{p0}」的就绪文档，原始文件将保存到 knowledge-base 目录。", {
              p0: workspaceName,
            })}
          </SheetDescription>
        </SheetHeader>

        <div className="flex items-center justify-between border-b border-border/60 px-5 py-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={partiallyChecked ? "indeterminate" : allChecked}
              onCheckedChange={toggleAll}
              disabled={readyDocs.length === 0 || syncing}
              aria-label={t("全选")}
            />
            {t("全选")}
          </label>
          <span className="text-xs text-muted-foreground">
            {t("已选 {p0}/{p1} 篇", { p0: selectedCount, p1: allReadyIds.length })}
          </span>
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-3">
          {isLoading ? (
            <div className="space-y-2 p-2" role="status" aria-label={t("正在加载文档")}>
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
            </div>
          ) : docs.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              {t("知识库暂无文档，请先上传文档。")}
            </p>
          ) : (
            docs.map((doc) => {
              const selectable = doc.status === "ready" && Boolean(doc.downloadUrl);
              const checked = selectable && selectedIds.has(doc.id);
              return (
                <label
                  key={doc.id}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors ${
                    selectable ? "cursor-pointer hover:bg-accent" : "opacity-60"
                  }`}
                >
                  <Checkbox
                    checked={checked}
                    disabled={!selectable || syncing}
                    onCheckedChange={() => toggleOne(doc.id)}
                    aria-label={doc.filename}
                  />
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{doc.filename}</p>
                    <p className="text-xs text-muted-foreground">
                      {(doc.sizeBytes / 1024).toLocaleString(locale, {
                        maximumFractionDigits: 1,
                      })}{" "}
                      KB
                    </p>
                  </div>
                  {!selectable && (
                    <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground">
                      {doc.status === "failed" ? t("解析失败") : t("未就绪")}
                    </span>
                  )}
                </label>
              );
            })
          )}
        </div>

        <SheetFooter className="border-t border-border/60 p-4">
          <Button
            size="lg"
            className="w-full"
            disabled={syncing || selectedCount === 0}
            onClick={() => {
              const ids = allReadyIds.filter((id) => selectedIds.has(id));
              handleOpenChange(false);
              onConfirm(ids);
            }}
          >
            {syncing ? (
              <Loader2 data-icon="inline-start" className="animate-spin" />
            ) : (
              <RefreshCw data-icon="inline-start" />
            )}
            {syncing
              ? t("正在同步…")
              : t("开始同步（已选 {p0} 篇）", { p0: selectedCount })}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
