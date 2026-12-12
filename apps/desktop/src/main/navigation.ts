/** Check whether a navigation target belongs to the trusted Web/Auth origins. */
export function isAllowedAppUrl(targetUrl: string, allowedOrigins: string[]): boolean {
  try {
    const url = new URL(targetUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return allowedOrigins.some((origin) => url.origin === new URL(origin).origin);
  } catch {
    return false;
  }
}

/** Only http(s) URLs may be handed off to the OS default browser. */
export function isExternalBrowserUrl(targetUrl: string): boolean {
  try {
    const protocol = new URL(targetUrl).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export type WindowOpenAction =
  { action: "route"; path: string } | { action: "external" } | { action: "deny" };

/** Route trusted in-app popups internally, and force desktop browser-login popups into the OS browser. */
export function resolveWindowOpenAction(
  targetUrl: string,
  allowedOrigins: readonly string[],
): WindowOpenAction {
  if (isAllowedAppUrl(targetUrl, [...allowedOrigins])) {
    const url = new URL(targetUrl);
    if (url.searchParams.get("client") === "desktop") return { action: "external" };
    return { action: "route", path: `${url.pathname}${url.search}` };
  }
  return isExternalBrowserUrl(targetUrl) ? { action: "external" } : { action: "deny" };
}
