import { isAllowedAppUrl } from "./navigation";

/** Only grant microphone capture (`media`) to the trusted Web/Auth app origins. */
export function isTrustedMediaPermission(
  requestingUrl: string,
  permission: string,
  allowedOrigins: readonly string[],
  requestingOrigin = "",
): boolean {
  if (permission !== "media") return false;
  return (
    isAllowedAppUrl(requestingUrl, [...allowedOrigins]) ||
    (Boolean(requestingOrigin) && isAllowedAppUrl(requestingOrigin, [...allowedOrigins]))
  );
}
