"use client";
import { useI18n } from "@kqa/i18n";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@kqa/ui/components/button";
import { Input } from "@kqa/ui/components/input";
import { Label } from "@kqa/ui/components/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@kqa/ui/components/card";
import { BookOpenCheck, ExternalLink, MailCheck } from "lucide-react";
// Relative import: apps/web re-exports this page and resolves @/* against apps/web/src.
import { safeNextPath } from "../../lib/safe-next";
import { buildDesktopAuthCallback } from "../../lib/desktop-auth";

const WEB_APP_URL = process.env.NEXT_PUBLIC_WEB_APP_URL ?? "http://app.lvh.me:3100";

export default function SignInPage() {
  return (
    <Suspense fallback={null}>
      <SignInForm />
    </Suspense>
  );
}

function SignInForm() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const isDesktopClient = searchParams.get("client") === "desktop";
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [desktopCallbackUrl, setDesktopCallbackUrl] = useState("");
  const [resetMode, setResetMode] = useState(false);
  const [resetSent, setResetSent] = useState<{ email: string; local: boolean } | null>(null);
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    if (resetMode) {
      setLoading(true);
      const form = new FormData(e.currentTarget);
      try {
        const res = await fetch("/api/password/forgot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: form.get("email") }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? t("发送失败，请稍后重试"));
          return;
        }
        setResetSent({
          email: String(form.get("email") ?? "").trim(),
          local: data.emailDelivery === "local",
        });
      } catch {
        setError(t("网络异常，请稍后重试"));
      } finally {
        setLoading(false);
      }
      return;
    }
    setLoading(true);
    const form = new FormData(e.currentTarget);
    const res = await fetch("/api/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: form.get("email"),
        password: form.get("password"),
        ...(isDesktopClient ? { client: "desktop" } : {}),
      }),
    });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) {
      setError(data.error ?? t("登录失败"));
      return;
    }
    const next = safeNextPath(searchParams.get("next")) ?? "/chat";
    if (isDesktopClient && data.session?.access_token && data.session?.refresh_token) {
      const callbackUrl = buildDesktopAuthCallback(data.session, next);
      setDesktopCallbackUrl(callbackUrl);
      window.location.href = callbackUrl;
      return;
    }
    // 登录成功，跳回主应用（cookie 已写在父域名上，子域名直接生效）
    window.location.href =
      data.membershipStatus !== "active"
        ? `${WEB_APP_URL}/membership`
        : next
          ? new URL(next, WEB_APP_URL).href
          : WEB_APP_URL;
  }
  if (desktopCallbackUrl) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4 py-20">
        <Card className="w-full max-w-sm text-center">
          <CardHeader>
            <CardTitle className="text-xl">{t("登录成功")}</CardTitle>
            <CardDescription>{t("正在返回桌面客户端…")}</CardDescription>
          </CardHeader>
          <CardContent>
            <a href={desktopCallbackUrl} className="text-primary underline underline-offset-4">
              {t("如果没有自动跳转，请点击返回桌面端")}
            </a>
          </CardContent>
        </Card>
      </div>
    );
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4 py-20">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <BookOpenCheck className="size-5" />
          </div>
          <CardTitle className="text-xl">{t("企业知识问答助手")}</CardTitle>
          <CardDescription>{t("登录统一认证中心")}</CardDescription>
        </CardHeader>
        <CardContent>
          {resetSent ? (
            <div className="flex flex-col gap-4" role="status" aria-live="polite">
              <MailCheck className="size-8 text-primary" aria-hidden="true" />
              <p className="break-all text-sm font-medium">{resetSent.email}</p>
              <p className="text-sm text-muted-foreground">
                {t(
                  resetSent.local
                    ? "本地开发模式：重置密码邮件已发送到测试收件箱，不会发送到真实邮箱。请打开收件箱，找到该邮箱的邮件并点击重置链接。"
                    : "重置密码邮件已发送，请点击邮件中的链接重置密码。也请检查垃圾邮件。",
                )}
              </p>
              {resetSent.local && (
                <Button asChild>
                  <a href="http://127.0.0.1:55324" target="_blank" rel="noopener noreferrer">
                    {t("打开本地测试收件箱")}
                    <ExternalLink data-icon="inline-end" />
                  </a>
                </Button>
              )}
              <Button variant="outline" onClick={() => setResetSent(null)}>
                {t("返回登录")}
              </Button>
            </div>
          ) : (
            <form onSubmit={onSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">{t("邮箱")}</Label>
                <Input id="email" name="email" type="email" required placeholder="you@corp.com" />
              </div>
              {resetMode ? null : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password">{t("密码")}</Label>
                    <button
                      type="button"
                      className="text-sm text-primary underline-offset-4 hover:underline"
                      onClick={() => {
                        setResetMode(true);
                        setError("");
                      }}
                    >
                      {t("忘记密码？")}
                    </button>
                  </div>
                  <Input id="password" name="password" type="password" required />
                </div>
              )}
              {error && <p className="text-sm text-destructive">{t(error)}</p>}
              <Button type="submit" className="w-full" disabled={loading}>
                {loading
                  ? resetMode
                    ? t("发送中…")
                    : t("登录中…")
                  : resetMode
                    ? t("发送重置邮件")
                    : t("登录")}
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                {resetMode ? (
                  <button
                    type="button"
                    className="text-primary underline-offset-4 hover:underline"
                    onClick={() => {
                      setResetMode(false);
                      setError("");
                    }}
                  >
                    {t("返回登录")}
                  </button>
                ) : (
                  <>
                    {t("还没有账号？")}{" "}
                    <Link href="/signup" className="text-primary underline-offset-4 hover:underline">
                      {t("注册")}
                    </Link>
                  </>
                )}
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
