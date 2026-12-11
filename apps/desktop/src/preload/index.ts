import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

export interface DesktopBridge {
  platform: NodeJS.Platform;
  getInfo: () => Promise<{ platform: NodeJS.Platform; version: string } | null>;
  onDeepLink: (callback: (url: string) => void) => () => void;
}

const bridge: DesktopBridge = {
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke("desktop:get-info"),
  onDeepLink: (callback) => {
    const listener = (_event: IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on("deeplink:received", listener);
    return () => ipcRenderer.removeListener("deeplink:received", listener);
  },
};

contextBridge.exposeInMainWorld("desktop", bridge);
