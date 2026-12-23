"use client";

import { useSyncExternalStore } from "react";

import {
  clampSidebarWidth,
  parseSidebarWidth,
  SIDEBAR_WIDTH_CSS_VAR,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_STORAGE_KEY,
} from "@/components/app-shell/sidebar-width";

const listeners = new Set<() => void>();

type FailedWriteSnapshot = {
  width: number;
  storedValue: string | null;
};

let failedWrite: FailedWriteSnapshot | null = null;

function readRawSidebarWidth(): string | null {
  try {
    return window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Paints `width` on the rail without React: drags call this on every frame. */
export function applySidebarWidth(width: number): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty(
    SIDEBAR_WIDTH_CSS_VAR,
    `${clampSidebarWidth(width)}px`,
  );
}

export function readSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_WIDTH_DEFAULT;

  const storedValue = readRawSidebarWidth();
  if (failedWrite && storedValue === failedWrite.storedValue) return failedWrite.width;

  return parseSidebarWidth(storedValue) ?? SIDEBAR_WIDTH_DEFAULT;
}

/** Saves and paints `width`, clamped; `null` forgets the saved width and restores the default. */
export function writeSidebarWidth(width: number | null): void {
  if (typeof window === "undefined") return;

  const storedValue = readRawSidebarWidth();
  const next = width === null ? SIDEBAR_WIDTH_DEFAULT : clampSidebarWidth(width);

  try {
    if (width === null) window.localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
    else window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(next));
    failedWrite = null;
  } catch {
    // Keep the requested width for this tab when storage still holds the old value.
    failedWrite = { width: next, storedValue };
  }

  applySidebarWidth(next);
  for (const listener of listeners) listener();
}

function storageChanged(event: StorageEvent) {
  if (event.key !== SIDEBAR_WIDTH_STORAGE_KEY && event.key !== null) return;
  // Another tab resized its rail: follow it here.
  applySidebarWidth(readSidebarWidth());
  for (const listener of listeners) listener();
}

export function subscribeSidebarWidth(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", storageChanged);
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", storageChanged);
  };
}

/** The saved width in pixels. The server and first client paint use the default. */
export function useSidebarWidth(): number {
  return useSyncExternalStore(subscribeSidebarWidth, readSidebarWidth, () => SIDEBAR_WIDTH_DEFAULT);
}
