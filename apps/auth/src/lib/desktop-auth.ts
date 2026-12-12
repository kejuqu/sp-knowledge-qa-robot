/** Build the desktop deep link that hands the browser session back to the Electron app. */
export function buildDesktopAuthCallback(
  session: { access_token: string; refresh_token: string },
  next: string,
): string {
  const hash = new URLSearchParams({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    next,
  }).toString();
  return `kqa://auth/callback#${hash}`;
}
