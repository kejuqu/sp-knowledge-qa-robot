const PUBLIC_AUTH_PREFIXES = ["/signin", "/signup", "/auth/confirm"];

export interface InitialRouteInput {
  targetPath: string;
  authenticated: boolean;
}

/** Gate functional routes behind login while keeping public auth pages loop-free. */
export function resolveInitialRoute({ targetPath, authenticated }: InitialRouteInput): {
  urlPath: string;
} {
  if (
    PUBLIC_AUTH_PREFIXES.some(
      (prefix) => targetPath === prefix || targetPath.startsWith(`${prefix}?`),
    )
  ) {
    return { urlPath: targetPath };
  }
  if (authenticated) {
    return { urlPath: targetPath === "/" ? "/chat" : targetPath };
  }
  return { urlPath: `/signin?next=${encodeURIComponent(targetPath)}` };
}
