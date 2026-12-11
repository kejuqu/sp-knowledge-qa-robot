/** Allow only same-origin absolute paths (e.g. "/documents"); reject protocol-relative and control chars. */
export function safeNextPath(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return null;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 31 || value[i] === "\\") return null;
  }
  return value;
}
