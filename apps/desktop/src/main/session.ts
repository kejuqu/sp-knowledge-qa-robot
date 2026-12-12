export type SessionFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<Response>;

/** Probe the web app's session endpoint; treat HTTP or network failures as unauthenticated. */
export async function checkSession(fetchImpl: SessionFetch, webAppUrl: string): Promise<boolean> {
  try {
    const response = await fetchImpl(`${webAppUrl}/api/auth/session`, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { authenticated?: unknown };
    return body.authenticated === true;
  } catch {
    return false;
  }
}

/** Exchange browser-login tokens via /api/auth/session so Set-Cookie lands in Electron's cookie jar. */
export async function establishSession(
  fetchImpl: SessionFetch,
  webAppUrl: string,
  tokens: { accessToken: string; refreshToken: string },
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${webAppUrl}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}
