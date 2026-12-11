/** Allow only same-origin absolute paths (e.g. "/documents"); reject protocol-relative and control chars. */
export function safeNextPath(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return null;
  }
  if (/[\x00-\x1f\\]/.test(value)) return null;
  return value;
}
