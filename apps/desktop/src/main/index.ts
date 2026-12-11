import { app, BrowserWindow, dialog, ipcMain, net, session, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { resolveDesktopConfig, resolveDesktopMode, type DesktopConfig } from "./config";
import { extractDeepLinkFromArgv, parseDeepLink } from "./deeplink";
import { isAllowedAppUrl, isExternalBrowserUrl } from "./navigation";
import { resolveSessionProxy } from "./proxy";
import { checkSession } from "./session";
import { createNavigationGuard, resolveInitialRoute } from "./auth-gate";

const PROTOCOL_SCHEME = "kqa";
const navigationGuard = createNavigationGuard();
let mainWindow: BrowserWindow | null = null;
let desktopConfig: DesktopConfig | null = null;
let pendingDeepLinks: string[] = [];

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
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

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
    event.preventDefault();
    if (isExternalBrowserUrl(url)) void shell.openExternal(url);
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
  const win = mainWindow;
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
    dialog.showErrorBox("无法加载应用", `请确认服务已启动：${config.webAppUrl}\n${String(error)}`);
  }
}

async function handleDeepLink(rawUrl: string, config: DesktopConfig) {
  const target = parseDeepLink(rawUrl);
  if (!target) return;
  if (!mainWindow) {
    pendingDeepLinks.push(rawUrl);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  if (target.kind === "auth-callback") {
    const requestId = navigationGuard.begin();
    const callbackUrl = new URL("/api/auth/callback", config.webAppUrl);
    callbackUrl.searchParams.set("code", target.code);
    if (navigationGuard.isCurrent(requestId)) await mainWindow.loadURL(callbackUrl.href);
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

async function bootstrap(config: DesktopConfig) {
  if (!mainWindow) mainWindow = createWindow(config);

  if (pendingDeepLinks.length > 0) {
    await flushPendingDeepLinks(config);
  } else {
    await navigateToPath(config, "/chat");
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
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    const deepLink = extractDeepLinkFromArgv(argv);
    if (deepLink) enqueueOrHandleDeepLink(deepLink);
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
    if (BrowserWindow.getAllWindows().length === 0 && desktopConfig) {
      void bootstrap(desktopConfig);
    } else {
      mainWindow?.focus();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
