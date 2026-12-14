export type OsPlatform = "mac" | "windows" | "other";

/** Detect the OS from Electron's platform string first, then fall back to the browser User-Agent. */
export function detectOsPlatform(userAgent: string, desktopPlatform?: string): OsPlatform {
  if (desktopPlatform === "darwin") return "mac";
  if (desktopPlatform === "win32") return "windows";
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "mac";
  return "other";
}

const GUIDE_ERROR_CODES = new Set([
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "network",
]);

/** Whether a Web Speech API error should open the OS offline-dictation setup guide. */
export function shouldShowDictationGuide(errorCode: string): boolean {
  return GUIDE_ERROR_CODES.has(errorCode);
}

export function isPermissionError(errorCode: string): boolean {
  return errorCode === "not-allowed" || errorCode === "audio-capture";
}
