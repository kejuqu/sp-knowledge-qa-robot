import { app, BrowserWindow, dialog, ipcMain, net, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { resolveDesktopConfig, type DesktopConfig } from "./config";
import { parseDeepLink } from "./deeplink";
import { isAllowedAppUrl, isExternalBrowserUrl } from "./navigation";
import { checkSession } from "./session";
import { resolveInitialRoute } from "./auth-gate";

const PROTOCOL_SCHEME = "kqa";
let mainWindow: BrowserWindow | null = null;
let pendingDeepLinks: string[] = [];
let isReady = false;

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

function extractDeepLinkFromArgv(argv: string[]): string | undefined {
  return argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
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
    if (details.reason === "clean-exit" || details.reason === "aborted") return;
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
        if (response === 0) void bootstrap();
        else app.quit();
      });
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  return win;
}

async function navigateToPath(config: DesktopConfig, targetPath: string) {
  if (!mainWindow) return;
  try {
    const authenticated = await checkSession(net.fetch, config.webAppUrl);
    const { urlPath } = resolveInitialRoute({ targetPath, authenticated });
    const baseUrl =
      urlPath.startsWith("/signin") && config.authAppUrl !== config.webAppUrl
        ? config.authAppUrl
        : config.webAppUrl;
    await mainWindow.loadURL(new URL(urlPath, baseUrl).href);
  } catch (error) {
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
    const callbackUrl = new URL("/api/auth/callback", config.webAppUrl);
    callbackUrl.searchParams.set("code", target.code);
    await mainWindow.loadURL(callbackUrl.href);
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

async function bootstrap() {
  const config = resolveDesktopConfig(process.env);
  if (!mainWindow) mainWindow = createWindow(config);

  const queued = pendingDeepLinks;
  if (queued.length > 0) {
    await flushPendingDeepLinks(config);
  } else {
    await navigateToPath(config, "/chat");
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const deepLink = extractDeepLinkFromArgv(argv);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    if (deepLink) {
      void handleDeepLink(deepLink, resolveDesktopConfig(process.env));
    }
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    pendingDeepLinks.push(url);
    if (isReady) void flushPendingDeepLinks(resolveDesktopConfig(process.env));
  });

  app.whenReady().then(() => {
    loadLocalEnvFiles(process.env.DESKTOP_MODE);
    if (app.isPackaged) {
      app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
    } else {
      app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }

    ipcMain.handle("desktop:get-info", (event) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return null;
      return { platform: process.platform, version: app.getVersion() };
    });

    void bootstrap().finally(() => {
      isReady = true;
      void flushPendingDeepLinks(resolveDesktopConfig(process.env));
    });
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void bootstrap();
    } else {
      mainWindow?.focus();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
