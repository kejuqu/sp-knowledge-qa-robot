export type SessionFetch = (
  input: string,
  init?: { method?: string; signal?: AbortSignal },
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
