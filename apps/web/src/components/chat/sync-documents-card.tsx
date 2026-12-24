"use client";

import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
import { Card } from "@kqa/ui/components/card";
import { Loader2 } from "lucide-react";

export function SyncDocumentsCard({
  workspaceName,
  documentCount,
  syncing,
  onConfirm,
  onCancel,
}: {
  workspaceName?: string;
  documentCount?: number;
  syncing: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();

  return (
    <Card aria-busy={syncing} className="border-primary/30 bg-primary/5 p-4 shadow-none">
      <p className="text-sm font-medium">{t("同步文档到本地")}</p>
      <p className="mt-1 break-words text-sm text-muted-foreground">
        {documentCount === undefined
          ? t("将同步知识库全部就绪文档到工作目录：")
          : t("将同步选中的 {p0} 篇文档到工作目录：", { p0: documentCount })}
        {workspaceName && <span className="ml-1 break-all font-medium text-foreground">{workspaceName}</span>}
      </p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="sm" disabled={syncing} onClick={onCancel}>
          {t("取消同步")}
        </Button>
        <Button type="button" size="sm" disabled={syncing} onClick={onConfirm}>
          {syncing && <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" />}
          {syncing ? t("正在同步…") : t("同步到本地")}
        </Button>
      </div>
    </Card>
  );
}
