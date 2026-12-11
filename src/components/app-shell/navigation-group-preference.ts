"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

type NavigationGroupChoice = "expanded" | "collapsed";

export function navigationGroupPreferenceKey(viewerId: string, groupId: string) {
  return `wallie:nav-group:v1:${viewerId}:${groupId}`;
}

const listeners = new Set<() => void>();
// Keeps a choice this tab could not store (private mode, full quota) for same-tab readers.
const unsaved = new Map<string, NavigationGroupChoice>();

function readChoice(key: string): NavigationGroupChoice | null {
  const kept = unsaved.get(key);
  if (kept) return kept;
  try {
    const value = window.localStorage.getItem(key);
    return value === "expanded" || value === "collapsed" ? value : null;
  } catch {
    return null;
  }
}

function writeChoice(key: string, choice: NavigationGroupChoice) {
  try {
    window.localStorage.setItem(key, choice);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, choice);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const changed = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith("wallie:nav-group:")) listener();
  };
  window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", changed);
  };
}

/**
 * Whether a collapsible sidebar group is open. Arriving inside the group opens
 * it, and it stays open there until the viewer collapses it; elsewhere it
 * follows the viewer's last choice (collapsed until they expand it). Every
 * toggle is remembered per viewer. The server and first client paint have no
 * stored choice, so the rail hydrates without a mismatch.
 */
export function useNavigationGroupOpen({
  groupId,
  inside,
  viewerId,
}: {
  groupId: string;
  inside: boolean;
  viewerId: string;
}): [open: boolean, toggle: () => void] {
  const key = navigationGroupPreferenceKey(viewerId, groupId);
  const stored = useSyncExternalStore(
    subscribe,
    () => readChoice(key),
    () => null,
  );
  // A toggle while inside lasts until the location leaves the group.
  const [visit, setVisit] = useState<{ inside: boolean; open: boolean | null }>({
    inside,
    open: null,
  });
  if (visit.inside !== inside) setVisit({ inside, open: null });
  const open = inside ? (visit.open ?? true) : stored === "expanded";
  const toggle = useCallback(() => {
    const next = !open;
    writeChoice(key, next ? "expanded" : "collapsed");
    if (inside) setVisit({ inside, open: next });
  }, [inside, key, open]);
  return [open, toggle];
}
