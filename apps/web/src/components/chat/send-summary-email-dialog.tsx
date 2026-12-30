"use client";

import { useState } from "react";
import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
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
import { Textarea } from "@kqa/ui/components/textarea";
import { Loader2 } from "lucide-react";

export interface SendSummaryEmailValues {
  to: string;
  subject: string;
  content: string;
}

/**
 * 发送总结邮件确认框：收件人、主题、正文均可编辑。
 * 查不到用户（toEmail 为空）时提示手动填写；关闭弹窗 = 取消发送。
 */
export function SendSummaryEmailDialog({
  open,
  onOpenChange,
  toName,
  toEmail,
  subject,
  content,
  sending,
  onSend,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  toName?: string;
  toEmail?: string;
  subject: string;
  content: string;
  sending: boolean;
  onSend: (values: SendSummaryEmailValues) => void;
}) {
  const { t } = useI18n();
  const [wasOpen, setWasOpen] = useState(open);
  const [toDraft, setToDraft] = useState(toEmail ?? "");
  const [subjectDraft, setSubjectDraft] = useState(subject);
  const [contentDraft, setContentDraft] = useState(content);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setToDraft(toEmail ?? "");
      setSubjectDraft(subject);
      setContentDraft(content);
    }
  }

  const canSend = !sending && toDraft.trim().length > 0 && subjectDraft.trim().length > 0;

  function handleOpenChange(next: boolean) {
    if (sending) return;
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("确认发送邮件")}</DialogTitle>
          <DialogDescription>
            {toName
              ? t("发送给 {p0}", { p0: toName })
              : t("未找到对应用户，请手动填写收件人邮箱")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="send-email-to">{t("收件人")}</Label>
            <Input
              id="send-email-to"
              type="email"
              value={toDraft}
              onChange={(event) => setToDraft(event.target.value)}
              disabled={sending}
              placeholder={toEmail ? "" : t("未找到对应用户，请手动填写收件人邮箱")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="send-email-subject">{t("主题")}</Label>
            <Input
              id="send-email-subject"
              value={subjectDraft}
              onChange={(event) => setSubjectDraft(event.target.value)}
              disabled={sending}
              maxLength={200}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="send-email-content">{t("正文")}</Label>
            <Textarea
              id="send-email-content"
              value={contentDraft}
              onChange={(event) => setContentDraft(event.target.value)}
              disabled={sending}
              rows={10}
              className="max-h-72 resize-y"
            />
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={sending}
            >
              {t("取消")}
            </Button>
            <Button
              type="button"
              disabled={!canSend}
              onClick={() =>
                onSend({ to: toDraft.trim(), subject: subjectDraft, content: contentDraft })
              }
            >
              {sending && <Loader2 data-icon="inline-start" className="animate-spin" />}
              {sending ? t("发送中…") : t("发送")}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
