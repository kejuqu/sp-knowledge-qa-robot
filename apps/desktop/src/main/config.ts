export interface DesktopConfig {
  webAppUrl: string;
  authAppUrl: string;
}

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, "");

/** Support both DESKTOP_MODE=online and the cross-platform `--online` CLI flag. */
export function resolveDesktopMode(
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
): string | undefined {
  return argv.includes("--online") ? "online" : env.DESKTOP_MODE;
}

export const DEFAULT_PRODUCTION_WEB_APP_URL = "https://sp-knowledge-qa-robot.vercel.app";

/** Resolve target Web and Auth origins: packaged builds default to production, dev defaults to local. */
export function resolveDesktopConfig(env: NodeJS.ProcessEnv, isPackaged = false): DesktopConfig {
  if (isPackaged || env.DESKTOP_MODE === "online") {
    const webAppUrl =
      env.WEB_APP_URL ??
      env.NEXT_PUBLIC_WEB_APP_URL ??
      (isPackaged ? DEFAULT_PRODUCTION_WEB_APP_URL : undefined);
    if (!webAppUrl) {
      throw new Error("线上模式缺少 WEB_APP_URL（或 NEXT_PUBLIC_WEB_APP_URL）配置");
    }
    const authAppUrl = env.AUTH_APP_URL ?? env.NEXT_PUBLIC_AUTH_APP_URL ?? webAppUrl;
    return { webAppUrl: trimTrailingSlash(webAppUrl), authAppUrl: trimTrailingSlash(authAppUrl) };
  }
  const webAppUrl =
    env.DESKTOP_WEB_APP_URL ??
    env.WEB_APP_URL ??
    env.NEXT_PUBLIC_WEB_APP_URL ??
    "http://app.lvh.me:3100";
  const authAppUrl =
    env.DESKTOP_AUTH_APP_URL ??
    env.AUTH_APP_URL ??
    env.NEXT_PUBLIC_AUTH_APP_URL ??
    "http://auth.lvh.me:3001";
  return { webAppUrl: trimTrailingSlash(webAppUrl), authAppUrl: trimTrailingSlash(authAppUrl) };
}
