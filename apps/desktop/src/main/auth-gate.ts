const PUBLIC_AUTH_PREFIXES = ["/signin", "/signup", "/auth/confirm"];

export interface InitialRouteInput {
  targetPath: string;
  authenticated: boolean;
}

/** Gate functional routes behind login while keeping public auth pages (query or hash) loop-free. */
export function resolveInitialRoute({ targetPath, authenticated }: InitialRouteInput): {
  urlPath: string;
} {
  const pathname = targetPath.split(/[?#]/, 1)[0];
  if (PUBLIC_AUTH_PREFIXES.includes(pathname)) {
    return { urlPath: targetPath };
  }
  if (authenticated) {
    return { urlPath: targetPath === "/" ? "/chat" : targetPath };
  }
  return { urlPath: `/signin?next=${encodeURIComponent(targetPath)}` };
}

/** Monotonic guard ensuring a slow session probe never overwrites a newer deep link navigation. */
export function createNavigationGuard() {
  let latest = 0;
  return {
    begin: () => ++latest,
    isCurrent: (id: number) => id === latest,
  };
}
