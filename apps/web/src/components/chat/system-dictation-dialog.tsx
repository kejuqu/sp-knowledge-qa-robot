"use client";

import { useState } from "react";
import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@kqa/ui/components/dialog";
import { ExternalLink, Keyboard, Loader2 } from "lucide-react";
import { toast } from "@kqa/ui/components/sonner";
import { detectOsPlatform, type OsPlatform } from "@/lib/os-dictation";
import { getDesktopBridge, useIsDesktop } from "@/lib/use-desktop";

export type DictationGuideReason = "permission" | "service";

interface SystemDictationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: DictationGuideReason;
}

export function SystemDictationDialog({ open, onOpenChange, reason }: SystemDictationDialogProps) {
  const { t } = useI18n();
  const isDesktop = useIsDesktop();
  const [opening, setOpening] = useState(false);
  const bridge = getDesktopBridge();
  const os: OsPlatform = detectOsPlatform(
    typeof navigator === "undefined" ? "" : navigator.userAgent,
    bridge?.platform,
  );
  const shortcut = os === "windows" ? "Win + H" : "Fn / F5";
  const canOpenSettings = Boolean(isDesktop && os !== "other" && bridge?.openDictationSettings);

  async function handleOpenSettings() {
    if (!bridge?.openDictationSettings || opening) return;
    setOpening(true);
    try {
      const result = await bridge.openDictationSettings();
      if (!result.ok) toast.error(result.error || t("无法打开系统设置"));
    } finally {
      setOpening(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("开启系统离线听写")}</DialogTitle>
          <DialogDescription>
            {reason === "permission"
              ? t(
                  "当前应用未获得麦克风权限。你可以开启系统自带的离线听写功能，无需依赖浏览器在线识别服务：",
                )
              : t(
                  "浏览器内置语音识别服务在当前网络不可用。推荐使用系统自带的离线听写功能，直接在输入框中语音输入：",
                )}
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border bg-muted/40 p-4 text-sm">
          {os === "other" ? (
            <p className="text-muted-foreground">
              {t("请在 Chrome/Edge 浏览器中检查麦克风权限，或确认系统已启用听写功能后重试。")}
            </p>
          ) : (
            <ol className="list-decimal space-y-2.5 pl-5 leading-relaxed text-foreground">
              {os === "mac" ? (
                <>
                  <li>
                    {t(
                      "打开“系统设置 → 键盘 → 听写”，开启听写并将语言设为中文（Apple 芯片 Mac 支持端侧离线识别）。",
                    )}
                  </li>
                  {isDesktop && reason === "permission" && (
                    <li>
                      {t("桌面端还需在“系统设置 → 隐私与安全性 → 麦克风”中允许 Knowledge QA。")}
                    </li>
                  )}
                  <li>
                    {t("回到聊天输入框，按下听写快捷键开始说话，文字会直接输入到光标处。")}
                    <span className="mt-1 inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 font-mono text-xs font-medium">
                      <Keyboard className="size-3.5" />
                      {shortcut}
                    </span>
                  </li>
                </>
              ) : (
                <>
                  <li>{t("打开“设置 → 时间和语言 → 语音”，确认已下载中文语音识别语言包。")}</li>
                  <li>
                    {t("回到聊天输入框，唤起系统语音输入即可直接说话转文字。")}
                    <span className="mt-1 inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 font-mono text-xs font-medium">
                      <Keyboard className="size-3.5" />
                      {shortcut}
                    </span>
                  </li>
                  {reason === "permission" && (
                    <li>
                      {t(
                        "若仍提示无权限，请在“设置 → 隐私和安全性 → 麦克风”中允许应用访问麦克风。",
                      )}
                    </li>
                  )}
                </>
              )}
            </ol>
          )}
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t("我知道了")}</Button>
          </DialogClose>
          {canOpenSettings && (
            <Button onClick={() => void handleOpenSettings()} disabled={opening}>
              {opening ? (
                <Loader2 data-icon="inline-start" className="animate-spin" />
              ) : (
                <ExternalLink data-icon="inline-start" />
              )}
              {t("打开系统设置")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
