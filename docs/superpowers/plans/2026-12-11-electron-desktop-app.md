# Electron Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a pnpm-managed Electron desktop app (`apps/desktop`) that loads the existing Next.js web app in local or online mode, supports `kqa://` deep links, and enforces login before entering functional routes.

**Architecture:** `apps/desktop` (`@kqa/desktop`) is a secure Electron shell (context isolation + sandboxed preload, no Node integration) that loads the existing `@kqa/web` / `@kqa/auth` origins rather than bundling a separate SPA. Two scripts (`dev` for local `http://app.lvh.me:3100`, `dev:online` for the deployed `WEB_APP_URL`) select the target origin. The main process resolves deep links, checks session state via a new `GET /api/auth/session` endpoint, and routes unauthenticated users to `/signin?next=<path>` so they land on the requested functional page after login.

**Tech Stack:** Electron 45, electron-builder 26, TypeScript 5.8 (CommonJS output via `tsc`), Vitest 5, pnpm 11 + Turborepo 2.

## Global Constraints

- Package manager is pnpm (`pnpm@11.0.9`); workspace globs `apps/*` and `packages/*` already exist.
- Security defaults are mandatory: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; never expose raw `ipcRenderer` in preload.
- Custom protocol scheme is `kqa` (`kqa://`).
- Local mode loads `http://app.lvh.me:3100` and allows auth origin `http://auth.lvh.me:3001`; online mode loads `WEB_APP_URL` (fallback `NEXT_PUBLIC_WEB_APP_URL`) and allows the auth origin derived from `AUTH_APP_URL`.
- Do not restart the VS Code extension after finishing (project `AGENTS.md` rule).
- End git commit messages with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **Deep link edge cases:** `kqa://chat`, `kqa:///documents`, `kqa://open?path=/chat/123`, `kqa://auth/callback?code=...`, malformed URLs, and open-redirect attempts (`kqa://open?path=https://evil.com` or `//evil.com`) must resolve to safe relative app paths or `/chat`, never an external origin.
2. **Unauthenticated deep link / cold start:** opening `kqa://documents` while logged out must open `/signin?next=/documents` and land on `/documents` only after successful login; logged-in users go straight to `/documents`.
3. **Navigation escape:** `window.open` or `target=_blank` links to external domains must open in the system browser via `shell.openExternal`, not inside the Electron window; in-window navigation to non-app origins is blocked.
4. **macOS vs Windows/Linux lifecycle:** macOS `open-url` can fire before `app.whenReady()` (must queue the URL until the window exists), and Windows/Linux second-instance argv deep links must focus the existing window.
5. **Online mode missing config:** running `dev:online` without `WEB_APP_URL` / `NEXT_PUBLIC_WEB_APP_URL` should fail fast with a clear error instead of opening a blank window.

---

### Task 1: Web Session Status & Post-Login `next` Redirect

**Files:**
- Modify: `apps/auth/src/app/api/auth/session/route.ts`
- Modify: `apps/auth/src/app/signin/page.tsx`
- Test: `packages/auth/src/session-status-route.test.ts`

**Interfaces:**
- Produces: `GET /api/auth/session` returning `200 { authenticated: boolean }` (uses `getSupabaseServerClient().auth.getUser()` and checks `user.email_confirmed_at`).
- Produces: `GET /signin?next=/documents` honors a safe relative `next` path (starts with `/`, not `//`, no `\`) after `POST /api/signin` succeeds with `membershipStatus === "active"`, navigating to `${WEB_APP_URL}${next}`. Otherwise falls back to existing `WEB_APP_URL` or `/membership` behavior.

- [ ] **Step 1: Write the failing route test**

Add `packages/auth/src/session-status-route.test.ts` mocking `@kqa/auth/next` (`vi.mock("@kqa/auth/next")`) with `getSupabaseServerClient` returning `auth.getUser()` for: (a) anonymous (`user: null`) -> `{ authenticated: false }` with status 200; (b) unverified email (`email_confirmed_at: null`) -> `{ authenticated: false }`; (c) verified user -> `{ authenticated: true }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @kqa/auth exec vitest run src/session-status-route.test.ts`
Expected: FAIL (`GET` is not exported).

- [ ] **Step 3: Implement `GET` in `apps/auth/src/app/api/auth/session/route.ts`**

Export `async function GET()` using `getSupabaseServerClient()` and return `Response.json({ authenticated: Boolean(user?.email_confirmed_at) })`. Keep existing `POST` untouched.

- [ ] **Step 4: Add `next` support to `apps/auth/src/app/signin/page.tsx`**

Read `next` via `useSearchParams()` (wrapped in `<Suspense>` per Next.js App Router rules). Validate with a pure helper `safeNextPath(value: string | null): string | null` (must start with single `/`, not `//`, no `\` or control chars). On active membership, navigate to `safeNext ? new URL(safeNext, WEB_APP_URL).href : WEB_APP_URL`.

- [ ] **Step 5: Run tests and typecheck**

Run: `pnpm --filter @kqa/auth test && pnpm --filter @kqa/auth-app typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add apps/auth/src/app/api/auth/session/route.ts apps/auth/src/app/signin/page.tsx packages/auth/src/session-status-route.test.ts
git commit -m "feat: add session status endpoint and signin next redirect"
```

---

### Task 2: Desktop Package Scaffold, Config & Deep Link Resolution

**Files:**
- Create: `apps/desktop/package.json`
- Create: `apps/desktop/tsconfig.json`
- Create: `apps/desktop/tsconfig.build.json`
- Create: `apps/desktop/electron-builder.yml`
- Create: `apps/desktop/src/main/config.ts`
- Create: `apps/desktop/src/main/deeplink.ts`
- Create: `apps/desktop/src/main/navigation.ts`
- Test: `apps/desktop/src/main/deeplink.test.ts`

**Interfaces:**
- Produces: `resolveDesktopConfig(env: NodeJS.ProcessEnv): { webAppUrl: string; authAppUrl: string }` — in `online` mode uses `env.WEB_APP_URL ?? env.NEXT_PUBLIC_WEB_APP_URL` (throws if missing); in `local` mode defaults `WEB_APP_URL` to `http://app.lvh.me:3100` and `AUTH_APP_URL` to `http://auth.lvh.me:3001`.
- Produces: `parseDeepLink(rawUrl: string): { kind: "route"; path: string } | { kind: "auth-callback"; code: string } | null` — maps `kqa://chat` -> `/chat`, `kqa:///documents` -> `/documents`, `kqa://open?path=/...` -> validated path, `kqa://auth/callback?code=...` -> PKCE code; rejects external/`//` paths and unknown hosts.
- Produces: `isAllowedAppUrl(targetUrl: string, allowedOrigins: string[]): boolean` — exact `origin` match against allowed origins only.

- [ ] **Step 1: Write failing tests for config, deeplink, and navigation**

In `apps/desktop/src/main/deeplink.test.ts` (Vitest), assert:
- `resolveDesktopConfig({ DESKTOP_MODE: "online" })` throws; `{ DESKTOP_MODE: "online", WEB_APP_URL: "https://qa.example.com" }` returns that web URL and same auth URL when `AUTH_APP_URL` is unset; local mode defaults to `http://app.lvh.me:3100` and `http://auth.lvh.me:3001`.
- `parseDeepLink("kqa://chat")` -> `{ kind: "route", path: "/chat" }`; `"kqa:///documents"` -> `"/documents"`; `"kqa://open?path=/settings"` -> `"/settings"`; `"kqa://auth/callback?code=abc"` -> `{ kind: "auth-callback", code: "abc" }`.
- `parseDeepLink("kqa://open?path=https://evil.com")`, `"kqa://open?path=//evil.com"`, `"https://evil.com/chat"` -> `null` or `{ kind: "route", path: "/chat" }` fallback (never external).
- `isAllowedAppUrl("http://app.lvh.me:3100/chat", ["http://app.lvh.me:3100"])` is `true`; `http://app.lvh.me:3100.evil.com` is `false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @kqa/desktop test`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `config.ts`, `deeplink.ts`, `navigation.ts`**

Keep each pure (no Electron imports) so unit tests run in Node without launching Electron. Validate `next`/deep-link paths with a shared internal check (single leading `/`, no `//` prefix, no backslashes).

- [ ] **Step 4: Create package config and install dependencies**

`apps/desktop/package.json`:
- `"name": "@kqa/desktop"`, `"main": "dist/main/index.js"`
- Scripts: `"build": "tsc -p tsconfig.build.json"`, `"dev": "pnpm build && electron ."`, `"dev:online": "DESKTOP_MODE=online pnpm build && electron ."`, `"typecheck": "tsc -p tsconfig.json --noEmit"`, `"test": "vitest run"`, `"dist": "pnpm build && electron-builder"`
- Dev deps: `electron: ^45.7.0`, `electron-builder: ^26.18.0`, `@kqa/tsconfig: workspace:*`, `typescript: ^5.8.0`, `vitest: ^5.0.5`, `@types/node: ^22.15.0`
- `electron-builder.yml`: `appId: com.kqa.desktop`, `productName: Knowledge QA`, `protocols: [{ name: kqa, schemes: [kqa] }]`, `files: [dist/**, package.json]`, `directories.output: release`, mac `dmg`/`zip`, win `nsis`, linux `AppImage`.
- `apps/desktop/tsconfig.build.json`: extends `base.json`, overrides `"module": "CommonJS"`, `"moduleResolution": "Node"`, `"noEmit": false`, `"outDir": "dist"`, `"rootDir": "src"`, includes `src/**/*.ts` excluding `**/*.test.ts`. Add `electron` to root `pnpm-workspace.yaml` `allowBuilds`.

- [ ] **Step 5: Run tests, typecheck, and root build**

Run: `pnpm install && pnpm --filter @kqa/desktop test && pnpm --filter @kqa/desktop typecheck && pnpm build`
Expected: all pass (Turborepo builds `apps/desktop` via `tsc`).

- [ ] **Step 6: Commit**

```bash
git add apps/desktop pnpm-workspace.yaml pnpm-lock.yaml
git commit -m "feat: scaffold desktop package with config and deep link parsing"
```

---

### Task 3: Electron Main Process, Auth Gate, Preload Bridge & Docs

**Files:**
- Create: `apps/desktop/src/main/session.ts`
- Create: `apps/desktop/src/main/auth-gate.ts`
- Create: `apps/desktop/src/main/index.ts`
- Create: `apps/desktop/src/preload/index.ts`
- Create: `apps/desktop/README.md`
- Test: `apps/desktop/src/main/auth-gate.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: `resolveDesktopConfig`, `parseDeepLink`, `isAllowedAppUrl` from Task 2; `GET /api/auth/session` from Task 1.
- Produces: `resolveInitialRoute(input: { targetPath: string; authenticated: boolean }): { urlPath: string }` — if `targetPath` is public auth (`/signin`, `/signup`, `/auth/confirm`) returns it unchanged; if `authenticated` returns `targetPath`; else returns `/signin?next=${encodeURIComponent(targetPath)}`.
- Produces: `checkSession(fetchImpl, webAppUrl): Promise<boolean>` — `GET ${webAppUrl}/api/auth/session` with Electron `net.fetch`, returns `body.authenticated === true`, `false` on network error.
- Produces: `window.desktop` preload API (`{ platform: string; onDeepLink(cb: (url: string) => void): () => void }`) via `contextBridge.exposeInMainWorld`.

- [ ] **Step 1: Write failing tests for `resolveInitialRoute` and `checkSession`**

In `apps/desktop/src/main/auth-gate.test.ts`:
- anonymous + `/documents` -> `/signin?next=%2Fdocuments`
- authenticated + `/documents` -> `/documents`
- anonymous + `/signin` -> `/signin` (no redirect loop)
- `checkSession` with mocked fetch returning `{ authenticated: true }` -> `true`; HTTP 500 or rejected promise -> `false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @kqa/desktop test`
Expected: FAIL (`auth-gate.ts` / `session.ts` missing).

- [ ] **Step 3: Implement `session.ts` and `auth-gate.ts`**

Pure/dependency-injected functions so tests run without Electron binary.

- [ ] **Step 4: Implement `src/main/index.ts` and `src/preload/index.ts`**

- `index.ts`: single-instance lock; register `kqa` protocol (`app.setAsDefaultProtocolClient("kqa", process.execPath, [app.getAppPath()])` when unpackaged); buffer `open-url` (macOS) and `second-instance` argv deep links until `whenReady()`.
- On launch / deep link: resolve target path (for `auth-callback`, forward code to `${webAppUrl}/api/auth/callback?code=...` which sets cookies and redirects to `/chat`); otherwise call `checkSession(net.fetch, webAppUrl)` -> `resolveInitialRoute` -> `mainWindow.loadURL(new URL(urlPath, webAppUrl).href)`.
- Security: `setWindowOpenHandler` opens http/https URLs in `shell.openExternal` and denies window creation; `will-navigate` allows only `isAllowedAppUrl` against `[webAppUrl, authAppUrl]`, otherwise `preventDefault()` + `shell.openExternal`. Handle `render-process-gone` with a reload prompt.
- `preload/index.ts`: expose `platform` and `onDeepLink` (ipcRenderer `on` wrapper returning an unsubscribe function).

- [ ] **Step 5: Verify build, tests, and Electron smoke run**

Run: `pnpm --filter @kqa/desktop test && pnpm --filter @kqa/desktop typecheck && pnpm build`
Then verify Electron launches against local web (`pnpm --filter @kqa/desktop dev`) if local servers are available; document manual verification steps (`open "kqa://chat"` while logged out vs logged in) in `apps/desktop/README.md` and add desktop commands to root `README.md`.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop README.md
git commit -m "feat: add Electron main process, auth gate, and deep link handling"
```
