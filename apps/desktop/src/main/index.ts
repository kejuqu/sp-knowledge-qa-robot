import { app, BrowserWindow, dialog, ipcMain, net, session, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { resolveDesktopConfig, resolveDesktopMode, type DesktopConfig } from "./config";
import { extractDeepLinkFromArgv, parseDeepLink } from "./deeplink";
import { isAllowedAppUrl, isExternalBrowserUrl } from "./navigation";
import { resolveSessionProxy } from "./proxy";
import { checkSession } from "./session";
import { createNavigationGuard, createSingleFlight, resolveInitialRoute } from "./auth-gate";

const PROTOCOL_SCHEME = "kqa";
const navigationGuard = createNavigationGuard();
let mainWindow: BrowserWindow | null = null;
let desktopConfig: DesktopConfig | null = null;
let pendingDeepLinks: string[] = [];

const LOADING_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#64748b;background:#fff}.spinner{width:20px;height:20px;border:2px solid #e2e8f0;border-top-color:#334155;border-radius:50%;animation:s .8s linear infinite;margin-right:10px}@keyframes s{to{transform:rotate(360deg)}}</style></head><body><div class="spinner"></div>正在加载…</body></html>`;

const toDataUrl = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

function errorHtml(detail: string): string {
  const escaped = detail.replace(
    /[&<>"]/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch,
  );
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#334155;background:#fff;gap:12px}p{color:#64748b}</style></head><body><strong>页面加载失败</strong><p>${escaped}</p><button onclick="location.reload()">重试</button></body></html>`;
}

function getLiveWindow(): BrowserWindow | null {
  if (mainWindow?.isDestroyed()) mainWindow = null;
  return mainWindow;
}

function loadLocalEnvFiles(mode: string | undefined) {
  const repoRoot = path.resolve(app.getAppPath(), "../..");
  const candidates = mode === "online" ? [".env.production", ".env.local"] : [".env", ".env.local"];
  for (const file of candidates) {
    const filePath = path.join(repoRoot, file);
    if (fs.existsSync(filePath)) {
      try {
        process.loadEnvFile(filePath);
      } catch (error) {
        console.warn(`[desktop] Failed to load ${file}:`, error);
      }
    }
  }
}

function createWindow(config: DesktopConfig): BrowserWindow {
  const allowedOrigins = [config.webAppUrl, config.authAppUrl];
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: "Knowledge QA",
    show: false,
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
  });
  // Fallback in case ready-to-show is delayed by a slow renderer.
  setTimeout(() => {
    if (!win.isDestroyed()) win.show();
  }, 3000);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedAppUrl(url, allowedOrigins)) {
      const target = new URL(url);
      void navigateToPath(config, `${target.pathname}${target.search}`);
    } else if (isExternalBrowserUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (isAllowedAppUrl(url, allowedOrigins)) return;
    if (url.startsWith("data:")) return;
    event.preventDefault();
    if (isExternalBrowserUrl(url)) void shell.openExternal(url);
  });

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    // -3 (ERR_ABORTED) happens when a newer navigation intentionally supersedes the current one.
    if (!isMainFrame || errorCode === -3 || win.isDestroyed()) return;
    void win.loadURL(toDataUrl(errorHtml(`${errorDescription} (${errorCode})`)));
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    void dialog
      .showMessageBox(win, {
        type: "error",
        buttons: ["重新加载", "退出"],
        defaultId: 0,
        cancelId: 1,
        message: "应用页面异常退出",
        detail: `原因：${details.reason}`,
      })
      .then(({ response }) => {
        if (response === 0) void bootstrap(config);
        else app.quit();
      });
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  return win;
}

async function navigateToPath(config: DesktopConfig, targetPath: string) {
  const win = getLiveWindow();
  if (!win) return;
  const requestId = navigationGuard.begin();
  try {
    const authenticated = await checkSession(net.fetch, config.webAppUrl);
    if (!navigationGuard.isCurrent(requestId) || win.isDestroyed()) return;
    const { urlPath } = resolveInitialRoute({ targetPath, authenticated });
    const baseUrl =
      urlPath.startsWith("/signin") && config.authAppUrl !== config.webAppUrl
        ? config.authAppUrl
        : config.webAppUrl;
    await win.loadURL(new URL(urlPath, baseUrl).href);
  } catch (error) {
    if (!navigationGuard.isCurrent(requestId) || win.isDestroyed()) return;
    // -3 (ERR_ABORTED) means a newer navigation superseded this one; don't render an error.
    if (error instanceof Error && error.message.includes("(-3)")) return;
    await win.loadURL(toDataUrl(errorHtml(`无法连接服务：${config.webAppUrl}\n${String(error)}`)));
  }
}

async function handleDeepLink(rawUrl: string, config: DesktopConfig) {
  const target = parseDeepLink(rawUrl);
  if (!target) return;
  const win = getLiveWindow();
  if (!win) {
    pendingDeepLinks.push(rawUrl);
    await bootstrap(config);
    return;
  }
  if (win.isMinimized()) win.restore();
  win.focus();
  if (target.kind === "auth-callback") {
    navigationGuard.begin();
    const callbackUrl = new URL("/api/auth/callback", config.webAppUrl);
    callbackUrl.searchParams.set("code", target.code);
    await win.loadURL(callbackUrl.href);
    return;
  }
  await navigateToPath(config, target.path);
}

async function flushPendingDeepLinks(config: DesktopConfig) {
  const queued = pendingDeepLinks;
  pendingDeepLinks = [];
  for (const url of queued) {
    await handleDeepLink(url, config);
  }
}

const bootstrap = createSingleFlight(async (config: DesktopConfig) => {
  if (!getLiveWindow()) {
    const win = createWindow(config);
    mainWindow = win;
    // Wait for the loading screen before navigating to avoid concurrent loadURL aborts (-3).
    await win.loadURL(toDataUrl(LOADING_HTML));
    if (win.isDestroyed()) return;
  }

  if (pendingDeepLinks.length > 0) {
    await flushPendingDeepLinks(config);
  } else {
    await navigateToPath(config, "/chat");
  }
});

function focusOrBootstrap() {
  const win = getLiveWindow();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  } else if (desktopConfig) {
    void bootstrap(desktopConfig);
  }
}

function enqueueOrHandleDeepLink(rawUrl: string) {
  if (desktopConfig) {
    void handleDeepLink(rawUrl, desktopConfig);
  } else {
    pendingDeepLinks.push(rawUrl);
  }
}

async function startApp() {
  const mode = resolveDesktopMode(process.env, process.argv);
  loadLocalEnvFiles(mode);
  desktopConfig = resolveDesktopConfig({ ...process.env, DESKTOP_MODE: mode });
  await session.defaultSession.setProxy(resolveSessionProxy(mode));

  if (app.isPackaged) {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  }

  const coldStartLink = extractDeepLinkFromArgv(process.argv);
  if (coldStartLink) pendingDeepLinks.push(coldStartLink);

  await bootstrap(desktopConfig);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const deepLink = extractDeepLinkFromArgv(argv);
    if (deepLink) enqueueOrHandleDeepLink(deepLink);
    else focusOrBootstrap();
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    enqueueOrHandleDeepLink(url);
  });

  app.whenReady().then(() => {
    ipcMain.handle("desktop:get-info", (event) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return null;
      return { platform: process.platform, version: app.getVersion() };
    });

    void startApp().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox("桌面端启动失败", message);
      app.quit();
    });
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) focusOrBootstrap();
    else getLiveWindow()?.focus();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
