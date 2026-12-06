"use client";

import { useEffect, useSyncExternalStore } from "react";

export const SESSIONS_VIEW_STORAGE_KEY = "wallie:sessions-view:v1";

export type SessionsViewPreference = "board" | "list";

export function parseSessionsViewPreference(
  value: string | null | undefined,
): SessionsViewPreference | null {
  return value === "board" || value === "list" ? value : null;
}

const listeners = new Set<() => void>();

type FailedWriteSnapshot = {
  view: SessionsViewPreference;
  storedValue: string | null;
};

let failedWrite: FailedWriteSnapshot | null = null;

function readRawSessionsView(): string | null {
  try {
    return window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function readSessionsViewPreference(): SessionsViewPreference | null {
  if (typeof window === "undefined") return null;

  const storedValue = readRawSessionsView();
  if (failedWrite && storedValue === failedWrite.storedValue) {
    return failedWrite.view;
  }

  return parseSessionsViewPreference(storedValue);
}

export function writeSessionsViewPreference(view: SessionsViewPreference): void {
  if (typeof window === "undefined") return;

  const storedValue = readRawSessionsView();

  try {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, view);
    failedWrite = null;
  } catch {
    // Keep the requested view for same-tab readers when storage still holds the old value.
    failedWrite = { view, storedValue };
  }

  for (const listener of listeners) listener();
}

export function subscribeSessionsViewPreference(listener: () => void): () => void {
  listeners.add(listener);

  const changed = (event: StorageEvent) => {
    if (event.key === SESSIONS_VIEW_STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", changed);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", changed);
  };
}

/** Server + first client paint share `null` so the nav href never causes a hydration mismatch. */
export function useSessionsViewPreference(): SessionsViewPreference | null {
  return useSyncExternalStore(
    subscribeSessionsViewPreference,
    readSessionsViewPreference,
    () => null,
  );
}

export function useRememberedSessionsView(
  activeView: SessionsViewPreference | null,
): SessionsViewPreference {
  const stored = useSessionsViewPreference();

  useEffect(() => {
    if (activeView !== null) writeSessionsViewPreference(activeView);
  }, [activeView]);

  return stored ?? "list";
}
