/** Deep link to the OS settings page where offline dictation / speech typing is enabled. */
export function resolveDictationSettingsUrl(platform: NodeJS.Platform): string | null {
  if (platform === "darwin") {
    return "x-apple.systempreferences:com.apple.Keyboard-Settings.extension";
  }
  if (platform === "win32") return "ms-settings:speech";
  return null;
}
