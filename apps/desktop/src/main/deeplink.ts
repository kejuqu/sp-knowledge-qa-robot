export type DeepLinkTarget =
  | { kind: "route"; path: string }
  | { kind: "auth-callback"; code: string }
  | { kind: "auth-session"; accessToken: string; refreshToken: string; next: string };

const ROUTE_ROOTS = new Set([
  "chat",
  "documents",
  "team",
  "settings",
  "account",
  "membership",
  "signin",
  "signup",
  "auth",
  "set-password",
]);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 31) return true;
  }
  return false;
}

/** Accept only single-slash same-origin paths; block protocol-relative URLs, backslashes, and control chars. */
export function isSafeRelativePath(value: string | null): value is string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return false;
  }
  return !value.includes("\\") && !hasControlChars(value);
}

export const PROTOCOL_SCHEME = "kqa";

/** Extract a kqa:// URL from cold-start or second-instance argv (Windows/Linux). */
export function extractDeepLinkFromArgv(argv: readonly string[]): string | undefined {
  return argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
}

/** Map kqa:// deep links (e.g. kqa://chat, kqa:///documents, kqa://open?path=/..., kqa://auth/callback?code=...) to app routes. */
export function parseDeepLink(rawUrl: string): DeepLinkTarget | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${PROTOCOL_SCHEME}:`) return null;

  if (url.hostname === "open") {
    const path = url.searchParams.get("path");
    return isSafeRelativePath(path) ? { kind: "route", path } : null;
  }

  if (url.hostname === "auth" && url.pathname === "/callback") {
    const fragment = new URLSearchParams(url.hash.slice(1));
    const accessToken = fragment.get("access_token");
    const refreshToken = fragment.get("refresh_token");
    if (
      accessToken &&
      refreshToken &&
      !hasControlChars(accessToken) &&
      !hasControlChars(refreshToken)
    ) {
      const nextParam = fragment.get("next");
      return {
        kind: "auth-session",
        accessToken,
        refreshToken,
        next: isSafeRelativePath(nextParam) ? nextParam : "/chat",
      };
    }
    const code = url.searchParams.get("code");
    return code && !hasControlChars(code) ? { kind: "auth-callback", code } : null;
  }

  const segments = url.hostname
    ? [url.hostname, ...url.pathname.split("/").filter(Boolean)]
    : url.pathname.split("/").filter(Boolean);
  if (segments.length === 0 || !ROUTE_ROOTS.has(segments[0])) return null;

  const path = `/${segments.join("/")}${url.search}${url.hash}`;
  return isSafeRelativePath(path) ? { kind: "route", path } : null;
}
