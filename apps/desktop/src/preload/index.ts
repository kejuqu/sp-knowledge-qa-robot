import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

export interface DesktopBridge {
  platform: NodeJS.Platform;
  getInfo: () => Promise<{ platform: NodeJS.Platform; version: string } | null>;
  openBrowserLogin: (nextPath: string) => Promise<{ ok: boolean; error?: string }>;
  onDeepLink: (callback: (url: string) => void) => () => void;
}

const bridge: DesktopBridge = {
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke("desktop:get-info"),
  openBrowserLogin: (nextPath: string) =>
    ipcRenderer.invoke("desktop:open-browser-login", nextPath),
  onDeepLink: (callback) => {
    const listener = (_event: IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on("deeplink:received", listener);
    return () => ipcRenderer.removeListener("deeplink:received", listener);
  },
};

contextBridge.exposeInMainWorld("desktop", bridge);
