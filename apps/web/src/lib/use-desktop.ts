"use client";
import { useSyncExternalStore } from "react";
import type { DesktopBridge } from "@/types/desktop";

const subscribe = () => () => {};
const getSnapshot = () => typeof window !== "undefined" && Boolean(window.desktop?.workspaces);
const getServerSnapshot = () => false;

/** 仅在 Electron 桌面客户端（preload 注入了 window.desktop.workspaces）中返回 true，避免 SSR 水合不一致。 */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** 水合完成前返回 false，水合后返回 true，避免在 effect 中同步 setState。 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, getServerSnapshot);
}

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined" || !window.desktop?.workspaces) return null;
  return window.desktop;
}
