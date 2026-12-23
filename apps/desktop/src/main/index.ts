import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  protocol,
  session,
  shell,
  systemPreferences,
} from "electron";
import fs from "node:fs";
import path from "node:path";
import { resolveDesktopConfig, resolveDesktopMode, type DesktopConfig } from "./config";
import {
  PROTOCOL_SCHEME,
  extractDeepLinkFromArgv,
  isSafeRelativePath,
  parseDeepLink,
} from "./deeplink";
import {
  INTERNAL_SCHEME,
  buildBrowserLoginUrl,
  internalPageUrl,
  isInternalPageUrl,
  renderInternalPage,
} from "./internal-pages";
import { isAllowedAppUrl, resolveWindowOpenAction } from "./navigation";
import { resolveSessionProxy } from "./proxy";
import { checkSession, establishSession } from "./session";
import { createNavigationGuard, createSingleFlight, resolveInitialRoute } from "./auth-gate";
import { registerWorkspaceIpc } from "./workspace-ipc";
import { registerChatExportIpc } from "./chat-export-ipc";
import { isTrustedMediaPermission } from "./permissions";
import { resolveDictationSettingsUrl } from "./os-settings";
import { getLogger, getLogFilePath, initLogger } from "./logger";

// 全局兜底：任何未被捕获的异常/Promise 拒绝都写进日志文件，便于事后排查。
process.on("uncaughtException", (error) => {
  getLogger().error("[desktop] uncaughtException:", error);
});
process.on("unhandledRejection", (reason) => {
  getLogger().error("[desktop] unhandledRejection:", reason);
});

const navigationGuard = createNavigationGuard();
let mainWindow: BrowserWindow | null = null;
let desktopConfig: DesktopConfig | null = null;
let pendingDeepLinks: string[] = [];

protocol.registerSchemesAsPrivileged([
  { scheme: INTERNAL_SCHEME, privileges: { standard: true, secure: true } },
]);

async function openInSystemBrowser(url: string) {
  console.info("[desktop] open-external:", url);
  try {
    await shell.openExternal(url);
  } catch (error) {
    getLogger().error("[desktop] open-external failed:", url, error);
    dialog.showErrorBox("无法打开系统浏览器", `${url}\n${String(error)}`);
  }
}

function getLiveWindow(): BrowserWindow | null {
  if (mainWindow?.isDestroyed()) mainWindow = null;
  return mainWindow;
}

function loadLocalEnvFiles(mode: string | undefined) {
  const repoRoot = path.resolve(__dirname, "../../../..");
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

  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = isTrustedMediaPermission(webContents.getURL(), permission, allowedOrigins);
    console.info("[desktop] permission-request:", permission, webContents.getURL(), "->", allowed);
    if (!allowed || permission !== "media" || process.platform !== "darwin") {
      callback(allowed);
      return;
    }
    void systemPreferences
      .askForMediaAccess("microphone")
      .then((granted) => {
        console.info("[desktop] macOS microphone access:", granted);
        callback(granted);
      })
      .catch(() => callback(false));
  });
  win.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const allowed = isTrustedMediaPermission(
      webContents?.getURL() ?? "",
      permission,
      allowedOrigins,
      requestingOrigin,
    );
    if (!allowed) {
      console.info(
        "[desktop] permission-check denied:",
        permission,
        webContents?.getURL(),
        requestingOrigin,
      );
    }
    return allowed;
  });

  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
  });
  // Fallback in case ready-to-show is delayed by a slow renderer.
  setTimeout(() => {
    if (!win.isDestroyed()) win.show();
  }, 3000);

  win.webContents.setWindowOpenHandler(({ url }) => {
    console.info("[desktop] window-open:", url);
    const decision = resolveWindowOpenAction(url, allowedOrigins);
    if (decision.action === "route") {
      void navigateToPath(config, decision.path);
    } else if (decision.action === "external") {
      void openInSystemBrowser(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    console.info("[desktop] will-navigate:", url);
    if (isInternalPageUrl(url)) return;
    const decision = resolveWindowOpenAction(url, allowedOrigins);
    if (decision.action === "route") return;
    event.preventDefault();
    if (decision.action === "external") void openInSystemBrowser(url);
  });

  // 把渲染进程（网页）的 console 警告/错误转发到日志文件——聊天请求等前端错误因此可见。
  win.webContents.on("console-message", (event) => {
    const { level, message, lineNumber, sourceId } = event;
    if (level !== "warning" && level !== "error") return;
    const source = sourceId ? ` (${sourceId}:${lineNumber})` : "";
    getLogger()[level === "error" ? "error" : "warn"](`[renderer] ${message}${source}`);
  });

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, url, isMainFrame) => {
    // -3 (ERR_ABORTED) happens when a newer navigation intentionally supersedes the current one.
    if (!isMainFrame || errorCode === -3 || win.isDestroyed()) return;
    getLogger().error("[desktop] did-fail-load:", url, `${errorDescription} (${errorCode})`);
    void win.loadURL(internalPageUrl("error", { detail: `${errorDescription} (${errorCode})` }));
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    getLogger().error("[desktop] render-process-gone:", details.reason, details);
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
    if (!authenticated) {
      await win.loadURL(internalPageUrl("login", { next: targetPath }));
      return;
    }
    const { urlPath } = resolveInitialRoute({ targetPath, authenticated });
    await win.loadURL(new URL(urlPath, config.webAppUrl).href);
  } catch (error) {
    if (!navigationGuard.isCurrent(requestId) || win.isDestroyed()) return;
    // -3 (ERR_ABORTED) means a newer navigation superseded this one; don't render an error.
    if (error instanceof Error && error.message.includes("(-3)")) return;
    getLogger().error("[desktop] navigate failed:", config.webAppUrl, error);
    await win.loadURL(
      internalPageUrl("error", { detail: `无法连接服务：${config.webAppUrl}\n${String(error)}` }),
    );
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
  if (target.kind === "auth-session") {
    const requestId = navigationGuard.begin();
    await win.loadURL(internalPageUrl("loading"));
    const ok = await establishSession(net.fetch, config.webAppUrl, target);
    if (!navigationGuard.isCurrent(requestId) || win.isDestroyed()) return;
    if (!ok) {
      await win.loadURL(
        internalPageUrl("error", { detail: "浏览器登录态已过期或无效，请重新登录" }),
      );
      return;
    }
    await navigateToPath(config, target.next);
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
    await win.loadURL(internalPageUrl("loading"));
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
  const logger = initLogger();
  logger.info(
    "[desktop] app starting:",
    `version=${app.getVersion()}`,
    `platform=${process.platform}`,
    `packaged=${app.isPackaged}`,
  );
  if (process.platform === "darwin" && process.defaultApp) {
    throw new Error("请使用 pnpm dev_desktop 或 pnpm dev_desktop_online 启动桌面客户端");
  }
  const protocolRegistered =
    process.platform === "darwin" || app.isPackaged
      ? app.setAsDefaultProtocolClient(PROTOCOL_SCHEME)
      : app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [
          path.resolve(process.argv[1]),
        ]);
  console.info(`[desktop] ${PROTOCOL_SCHEME}:// protocol registered:`, protocolRegistered);
  if (process.platform === "darwin" && !app.isDefaultProtocolClient(PROTOCOL_SCHEME)) {
    throw new Error("无法注册桌面登录回跳协议，请重新启动 Knowledge QA");
  }

  const mode = resolveDesktopMode(process.env, process.argv);
  if (!app.isPackaged) loadLocalEnvFiles(mode);
  desktopConfig = resolveDesktopConfig({ ...process.env, DESKTOP_MODE: mode }, app.isPackaged);
  logger.info(
    "[desktop] config:",
    `mode=${mode}`,
    `webAppUrl=${desktopConfig.webAppUrl}`,
    `logFile=${getLogFilePath() ?? "unknown"}`,
  );
  await session.defaultSession.setProxy(resolveSessionProxy(app.isPackaged ? "online" : mode));
  registerWorkspaceIpc({
    userDataDir: app.getPath("userData"),
    webAppUrl: desktopConfig.webAppUrl,
    getWindow: getLiveWindow,
    fetchWithSession: (url) => session.defaultSession.fetch(url),
  });
  registerChatExportIpc({
    userDataDir: app.getPath("userData"),
    webAppUrl: desktopConfig.webAppUrl,
    getWindow: getLiveWindow,
  });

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
    protocol.handle(INTERNAL_SCHEME, (request) =>
      renderInternalPage(request.url, desktopConfig?.authAppUrl ?? "http://auth.lvh.me:3001"),
    );

    ipcMain.handle("desktop:get-info", (event) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return null;
      return { platform: process.platform, version: app.getVersion() };
    });

    // 渲染进程显式上报日志（仅接受主窗口的来源），用于聊天请求等带上下文的错误记录。
    ipcMain.on("desktop:log", (event, level: unknown, message: unknown) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return;
      if (level !== "info" && level !== "warn" && level !== "error") return;
      if (typeof message !== "string" || !message) return;
      getLogger()[level](`[renderer] ${message.slice(0, 2000)}`);
    });

    ipcMain.handle("desktop:open-browser-login", async (event, nextPath: unknown) => {
      const senderUrl = event.senderFrame?.url ?? "";
      if (!mainWindow || event.sender !== mainWindow.webContents || !isInternalPageUrl(senderUrl)) {
        return { ok: false, error: "非法调用来源" };
      }
      if (!desktopConfig) return { ok: false, error: "桌面配置未就绪" };
      const safeNext =
        typeof nextPath === "string" && isSafeRelativePath(nextPath) ? nextPath : "/chat";
      const loginUrl = buildBrowserLoginUrl(desktopConfig.authAppUrl, safeNext);
      try {
        if (process.platform === "darwin" && !app.isDefaultProtocolClient(PROTOCOL_SCHEME)) {
          return { ok: false, error: "桌面登录回跳协议已变更，请重新启动 Knowledge QA" };
        }
        console.info("[desktop] open-browser-login:", loginUrl);
        await shell.openExternal(loginUrl);
        return { ok: true };
      } catch (error) {
        getLogger().error("[desktop] open-browser-login failed:", error);
        return { ok: false, error: String(error) };
      }
    });

    ipcMain.handle("desktop:open-dictation-settings", async (event) => {
      const senderUrl = event.senderFrame?.url ?? "";
      if (
        !mainWindow ||
        event.sender !== mainWindow.webContents ||
        !desktopConfig ||
        !isAllowedAppUrl(senderUrl, [desktopConfig.webAppUrl])
      ) {
        return { ok: false, error: "非法调用来源" };
      }
      const settingsUrl = resolveDictationSettingsUrl(process.platform);
      if (!settingsUrl) return { ok: false, error: "当前系统不支持直接打开听写设置" };
      try {
        await shell.openExternal(settingsUrl);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    });

    void startApp().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      getLogger().error("[desktop] startApp failed:", error);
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
