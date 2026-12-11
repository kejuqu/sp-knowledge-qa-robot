export type SessionProxyConfig = { mode: "system" } | { mode: "pac_script"; pacScript: string };

/**
 * Chromium ignores custom proxyBypassRules when mode is "system". In local development
 * (*.lvh.me resolves to 127.0.0.1), routing through an OS proxy yields an empty 502.
 * A PAC script sends local hosts DIRECT while preserving the system proxy for remote services.
 */
export function resolveSessionProxy(mode: string | undefined): SessionProxyConfig {
  if (mode === "online") return { mode: "system" };
  const script = [
    "function FindProxyForURL(url, host) {",
    '  if (isPlainHostName(host) || host === "127.0.0.1" || host === "localhost" || host === "lvh.me" || shExpMatch(host, "*.lvh.me")) return "DIRECT";',
    '  return "SYSTEM";',
    "}",
  ].join("\n");
  return { mode: "pac_script", pacScript: `data:text/javascript,${encodeURIComponent(script)}` };
}
