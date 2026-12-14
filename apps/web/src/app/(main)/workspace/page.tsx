"use client";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@kqa/i18n";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@kqa/ui/components/alert-dialog";
import { Button } from "@kqa/ui/components/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@kqa/ui/components/card";
import { Progress } from "@kqa/ui/components/progress";
import { Skeleton } from "@kqa/ui/components/skeleton";
import { TooltipHint } from "@kqa/ui/components/tooltip";
import { cn } from "@kqa/ui/lib/utils";
import {
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  FolderSync,
  HardDrive,
  Loader2,
  MonitorSmartphone,
  Trash2,
} from "lucide-react";
import { getDesktopBridge, useHydrated, useIsDesktop } from "@/lib/use-desktop";
import { SyncDocumentsSheet } from "@/components/workspace/sync-documents-sheet";
import type { DesktopSyncSummary, DesktopWorkspace } from "@/types/desktop";

interface SyncProgressState {
  completed: number;
  total: number;
  currentFilename: string;
}

export default function WorkspacePage() {
  const { t, locale } = useI18n();
  const isDesktop = useIsDesktop();
  const mounted = useHydrated();
  const [workspaces, setWorkspaces] = useState<DesktopWorkspace[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [picking, setPicking] = useState(false);
  const [sheetWorkspaceId, setSheetWorkspaceId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [progress, setProgress] = useState<SyncProgressState | null>(null);
  const [summary, setSummary] = useState<{
    workspaceId: string;
    result: DesktopSyncSummary;
  } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isDesktop) return;
    const bridge = getDesktopBridge();
    if (!bridge) return;
    let cancelled = false;
    bridge.workspaces
      .list()
      .then((items) => {
        if (cancelled) return;
        setWorkspaces(items);
        setSelectedId((current) => current ?? items[0]?.id ?? null);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    const unsubscribe = bridge.workspaces.onSyncProgress(({ workspaceId, progress: p }) => {
      setProgress({ completed: p.completed, total: p.total, currentFilename: p.currentFilename });
      setSyncingId((current) => current ?? workspaceId);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isDesktop]);

  const sheetWorkspace = workspaces.find((w) => w.id === sheetWorkspaceId) ?? null;
  const syncing = syncingId !== null;

  async function handlePick() {
    const bridge = getDesktopBridge();
    if (!bridge || picking) return;
    setPicking(true);
    setError("");
    try {
      const added = await bridge.workspaces.pick();
      if (!added) return;
      setWorkspaces((prev) => (prev.some((w) => w.id === added.id) ? prev : [...prev, added]));
      setSelectedId(added.id);
      setSummary(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPicking(false);
    }
  }

  async function handleRemove(id: string) {
    const bridge = getDesktopBridge();
    if (!bridge || syncing) return;
    try {
      await bridge.workspaces.remove(id);
      setWorkspaces((prev) => {
        const next = prev.filter((w) => w.id !== id);
        if (selectedId === id) {
          setSelectedId(next[0]?.id ?? null);
          setSummary(null);
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const handleSync = useCallback(
    async (documentIds: string[]) => {
      const bridge = getDesktopBridge();
      const targetId = sheetWorkspaceId;
      if (!bridge || !targetId || syncing) return;
      setSelectedId(targetId);
      setSyncingId(targetId);
      setProgress({ completed: 0, total: 0, currentFilename: "" });
      setSummary(null);
      setError("");
      try {
        const result = await bridge.workspaces.sync(targetId, { documentIds });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setSummary({ workspaceId: targetId, result: result.summary });
        const items = await bridge.workspaces.list();
        setWorkspaces(items);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncingId(null);
        setProgress(null);
      }
    },
    [sheetWorkspaceId, syncing],
  );

  if (!mounted) {
    return <WorkspaceSkeleton />;
  }

  if (!isDesktop) {
    return (
      <div className="p-6">
        <div className="mx-auto max-w-3xl">
          <h1 className="mb-1 text-xl font-semibold">{t("工作空间")}</h1>
          <p className="mb-6 text-sm text-muted-foreground">
            {t("管理本机工作目录，将知识库原始文档一键同步到本地文件夹。")}
          </p>
          <Card className="border-border/60">
            <CardHeader className="items-center py-12 text-center">
              <MonitorSmartphone className="mb-2 size-8 text-muted-foreground" />
              <CardTitle>{t("仅桌面客户端可用")}</CardTitle>
              <CardDescription>
                {t("工作空间功能依赖本地文件系统权限，请在企业知识问答助手桌面客户端中使用。")}
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </div>
    );
  }

  const percent =
    progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

  return (
    <div className="p-6">
      <div className="mx-auto max-w-3xl">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="mb-1 text-xl font-semibold">{t("工作空间")}</h1>
            <p className="text-sm text-muted-foreground">
              {t("管理本机工作目录，将知识库原始文档一键同步到本地文件夹。")}
            </p>
          </div>
          <Button variant="outline" onClick={handlePick} disabled={picking || syncing}>
            {picking ? (
              <Loader2 data-icon="inline-start" className="animate-spin" />
            ) : (
              <FolderPlus data-icon="inline-start" />
            )}
            {t("添加工作目录")}
          </Button>
        </div>

        {error && (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        {loading ? (
          <div className="space-y-3" role="status" aria-label={t("正在加载工作目录…")}>
            <Skeleton className="h-32 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        ) : workspaces.length === 0 ? (
          <Card className="border-dashed border-border/80">
            <CardHeader className="items-center py-12 text-center">
              <FolderSync className="mb-2 size-8 text-muted-foreground" />
              <CardTitle className="text-base">{t("尚未添加工作目录")}</CardTitle>
              <CardDescription>
                {t(
                  "点击右上角「添加工作目录」，选择本机用于存放知识库文档的文件夹，支持添加多个。",
                )}
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <div className="grid gap-3">
            {workspaces.map((workspace) => {
              const isSelected = workspace.id === selectedId;
              const isThisSyncing = syncingId === workspace.id;
              return (
                <Card
                  key={workspace.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => {
                    if (syncing) return;
                    setSelectedId(workspace.id);
                    setSummary(null);
                    setError("");
                  }}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === " ") && !syncing) {
                      e.preventDefault();
                      setSelectedId(workspace.id);
                    }
                  }}
                  className={cn(
                    "cursor-pointer border-border/60 transition-all hover:border-primary/50",
                    isSelected && "border-primary ring-1 ring-primary",
                  )}
                >
                  <CardHeader className="flex-row items-start gap-3 space-y-0 p-4">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <HardDrive className="size-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <CardTitle className="flex items-center gap-2 truncate text-sm">
                        {workspace.name}
                        {isSelected && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-normal text-primary">
                            <CheckCircle2 className="size-3.5" />
                            {t("已选择")}
                          </span>
                        )}
                      </CardTitle>
                      <div
                        className="mt-1 flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <CardDescription className="break-all font-mono text-xs">
                          {workspace.path}
                        </CardDescription>
                        <TooltipHint content={t("打开目录")} side="top">
                          <button
                            type="button"
                            className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                            aria-label={t("打开目录")}
                            disabled={syncing}
                            onClick={() =>
                              void getDesktopBridge()?.workspaces.open(workspace.id, "root")
                            }
                          >
                            <FolderOpen className="size-3.5" />
                          </button>
                        </TooltipHint>
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {workspace.lastSyncedAt
                          ? t("上次同步：{p0}", {
                              p0: new Date(workspace.lastSyncedAt).toLocaleString(locale, {
                                timeZone: "Asia/Shanghai",
                              }),
                            })
                          : t("尚未同步")}
                      </p>
                      {workspace.lastSyncedAt && (
                        <div
                          className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <span className="shrink-0">{t("同步位置：")}</span>
                          <span className="break-all font-mono">
                            {`${workspace.path}/knowledge-base`}
                          </span>
                          <TooltipHint content={t("打开同步目录")} side="top">
                            <button
                              type="button"
                              className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                              aria-label={t("打开同步目录")}
                              disabled={syncing}
                              onClick={() =>
                                void getDesktopBridge()?.workspaces.open(
                                  workspace.id,
                                  "knowledge-base",
                                )
                              }
                            >
                              <ExternalLink className="size-3.5" />
                            </button>
                          </TooltipHint>
                        </div>
                      )}
                    </div>
                    <div
                      className="flex shrink-0 flex-col items-end justify-between gap-3 self-stretch"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-2">
                        <AlertDialog>
                          <TooltipHint content={t("移除")} side="top">
                            <AlertDialogTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="size-8 text-muted-foreground hover:text-destructive"
                                disabled={syncing}
                                aria-label={t("移除")}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </AlertDialogTrigger>
                          </TooltipHint>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>{t("移除工作目录？")}</AlertDialogTitle>
                              <AlertDialogDescription>
                                {t("仅从列表中移除“{p0}”，不会删除本地已同步的文件。", {
                                  p0: workspace.path,
                                })}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
                              <AlertDialogAction onClick={() => void handleRemove(workspace.id)}>
                                {t("移除")}
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={syncing}
                          onClick={() => {
                            setSelectedId(workspace.id);
                            setSheetWorkspaceId(workspace.id);
                          }}
                        >
                          {isThisSyncing && (
                            <Loader2 data-icon="inline-start" className="animate-spin" />
                          )}
                          {isThisSyncing ? t("正在同步…") : t("同步知识库")}
                          <ChevronRight data-icon="inline-end" />
                        </Button>
                      </div>
                      <Button
                        size="sm"
                        disabled={syncing}
                        onClick={() => {
                          void getDesktopBridge()?.workspaces.open(workspace.id, "root");
                        }}
                      >
                        <FolderOpen data-icon="inline-start" />
                        {t("打开工作空间")}
                      </Button>
                    </div>
                  </CardHeader>
                  {isThisSyncing && progress && (
                    <div className="space-y-2 px-4 pb-4">
                      <Progress value={percent} />
                      <p className="text-xs text-muted-foreground">
                        {progress.total > 0
                          ? t("正在同步 {p0}/{p1}：{p2}", {
                              p0: progress.completed,
                              p1: progress.total,
                              p2: progress.currentFilename,
                            })
                          : t("正在同步…")}
                      </p>
                    </div>
                  )}
                  {summary?.workspaceId === workspace.id && !isThisSyncing && (
                    <p role="status" className="px-4 pb-3 text-xs text-primary">
                      {t("同步完成：共 {p0} 篇", { p0: summary.result.total })}
                      {summary.result.failed > 0 &&
                        t("，失败 {p0} 篇（下次同步将自动重试）", {
                          p0: summary.result.failed,
                        })}
                    </p>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
      {sheetWorkspace && (
        <SyncDocumentsSheet
          open={sheetWorkspaceId !== null}
          onOpenChange={(open) => {
            if (!open) setSheetWorkspaceId(null);
          }}
          workspaceName={sheetWorkspace.name}
          syncing={syncing}
          onConfirm={(ids) => void handleSync(ids)}
        />
      )}
    </div>
  );
}

function WorkspaceSkeleton() {
  return (
    <div className="p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-7 w-24" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  );
}
