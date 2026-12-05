"use client";

import dynamic from "next/dynamic";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import {
  hasOpenBlockingOverlay,
  isEditableShortcutTarget,
  isShortcutEnabled,
  normalizeShortcutKey,
  shouldIgnoreShortcutEvent,
  WorkspaceShortcutMatcher,
  type RegisteredShortcut,
} from "@/components/app-shell/workspace-shortcuts";

const LazyKeyboardShortcutsDialog = dynamic(
  () =>
    import("@/components/app-shell/keyboard-shortcuts-dialog").then(
      (module) => module.KeyboardShortcutsDialog,
    ),
  { loading: () => null, ssr: false },
);

const SHORTCUTS_ENABLED_STORAGE_KEY = "wallie:shortcuts-enabled:v1";

const enabledListeners = new Set<() => void>();

function readStoredEnabled() {
  try {
    return window.localStorage.getItem(SHORTCUTS_ENABLED_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function subscribeEnabled(listener: () => void) {
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
  };
}

function writeStoredEnabled(enabled: boolean) {
  try {
    window.localStorage.setItem(SHORTCUTS_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // The in-memory toggle should still work when storage is blocked.
  }
  for (const listener of enabledListeners) listener();
}

function shortcutSignature(shortcuts: readonly RegisteredShortcut[]) {
  return JSON.stringify(
    shortcuts.map((shortcut) => [
      shortcut.id,
      shortcut.section,
      shortcut.label,
      shortcut.keys,
      shortcut.sequence,
      shortcut.ariaKeyShortcuts,
      shortcut.enabled !== false,
    ]),
  );
}

export type WorkspaceShortcutsContextValue = {
  openDialog: () => void;
  closeDialog: () => void;
  register: (sourceId: string, shortcuts: readonly RegisteredShortcut[]) => void;
  unregister: (sourceId: string) => void;
  resetPending: () => void;
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  dialogOpen: boolean;
  pendingPrefix: string | null;
  shortcuts: readonly RegisteredShortcut[];
};

const WorkspaceShortcutsContext = createContext<WorkspaceShortcutsContextValue | null>(null);

export function useOptionalWorkspaceShortcuts() {
  return useContext(WorkspaceShortcutsContext);
}

export function useWorkspaceShortcuts() {
  const context = useContext(WorkspaceShortcutsContext);
  if (!context) {
    throw new Error("useWorkspaceShortcuts must be used inside WorkspaceShortcutsProvider");
  }
  return context;
}

export function useRegisterShortcuts(sourceId: string, shortcuts: readonly RegisteredShortcut[]) {
  const context = useContext(WorkspaceShortcutsContext);
  const register = context?.register;
  const unregister = context?.unregister;
  const latest = useRef(shortcuts);

  useEffect(() => {
    latest.current = shortcuts;
    if (!register) return;
    register(sourceId, shortcuts);
  }, [register, shortcuts, sourceId]);

  useEffect(() => {
    if (!register || !unregister) return;
    register(sourceId, latest.current);
    return () => unregister(sourceId);
  }, [register, sourceId, unregister]);
}

function ShortcutChordIndicator({
  pendingPrefix,
  shortcuts,
}: {
  pendingPrefix: string | null;
  shortcuts: readonly RegisteredShortcut[];
}) {
  const options = shortcuts.filter(
    (shortcut) =>
      shortcut.section === "navigation" &&
      shortcut.sequence.length === 2 &&
      shortcut.sequence[0] === pendingPrefix &&
      isShortcutEnabled(shortcut),
  );

  if (!pendingPrefix || options.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-[var(--z-toast)] flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-sheet px-3 py-2 text-xs text-muted shadow-[var(--shadow-elevated)]"
      data-shortcut-chord-indicator=""
      role="status"
    >
      <span className="font-medium text-foreground">Go to…</span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {options.map((shortcut) => (
          <span className="inline-flex items-center gap-1" key={shortcut.id}>
            <ShortcutHint alwaysVisible keys={[shortcut.keys[1] ?? shortcut.sequence[1]]} />
            <span>{shortcut.label}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

export function WorkspaceShortcutsProvider({
  children,
  pathname,
  shortcuts: providedShortcuts,
}: {
  children: ReactNode;
  pathname?: string;
  shortcuts?: readonly RegisteredShortcut[];
}) {
  const registryRef = useRef<Map<string, readonly RegisteredShortcut[]>>(new Map());
  const signaturesRef = useRef<Map<string, string>>(new Map());
  const [shortcuts, setShortcuts] = useState<readonly RegisteredShortcut[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pendingPrefix, setPendingPrefix] = useState<string | null>(null);
  const enabled = useSyncExternalStore(subscribeEnabled, readStoredEnabled, () => true);
  const enabledRef = useRef(enabled);
  const dialogOpenRef = useRef(dialogOpen);
  const matcherRef = useRef<WorkspaceShortcutMatcher | null>(null);
  if (matcherRef.current == null) {
    matcherRef.current = new WorkspaceShortcutMatcher({ onPendingChange: setPendingPrefix });
  }

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    dialogOpenRef.current = dialogOpen;
  }, [dialogOpen]);

  const publish = useCallback(() => {
    setShortcuts(Array.from(registryRef.current.values()).flat());
  }, []);

  const register = useCallback(
    (sourceId: string, next: readonly RegisteredShortcut[]) => {
      const signature = shortcutSignature(next);
      registryRef.current.set(sourceId, next);
      if (signaturesRef.current.get(sourceId) === signature) return;
      signaturesRef.current.set(sourceId, signature);
      publish();
    },
    [publish],
  );

  const unregister = useCallback(
    (sourceId: string) => {
      if (!registryRef.current.has(sourceId)) return;
      registryRef.current.delete(sourceId);
      signaturesRef.current.delete(sourceId);
      publish();
    },
    [publish],
  );

  const openDialog = useCallback(() => {
    matcherRef.current?.reset();
    setDialogOpen(true);
  }, []);
  const closeDialog = useCallback(() => setDialogOpen(false), []);
  const resetPending = useCallback(() => matcherRef.current?.reset(), []);
  const setEnabled = useCallback((value: boolean) => writeStoredEnabled(value), []);

  const providedLatest = useRef<readonly RegisteredShortcut[]>(providedShortcuts ?? []);

  useEffect(() => {
    providedLatest.current = providedShortcuts ?? [];
    if (providedShortcuts) register("shell", providedShortcuts);
  }, [providedShortcuts, register]);

  useEffect(() => {
    register("shell", providedLatest.current);
    return () => unregister("shell");
  }, [register, unregister]);

  useEffect(() => {
    matcherRef.current?.reset();
  }, [pathname]);

  useEffect(() => {
    const clear = () => matcherRef.current?.reset();
    window.addEventListener("blur", clear);
    return () => window.removeEventListener("blur", clear);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreShortcutEvent(event)) return;
      if (isEditableShortcutTarget(event.target)) return;

      const key = normalizeShortcutKey(event);
      const overlayRoot = document.getElementById(OVERLAY_ROOT_ID);

      if (key === "?") {
        if (hasOpenBlockingOverlay(overlayRoot, { allowShortcutsDialog: true })) return;
        event.preventDefault();
        matcherRef.current?.reset();
        setDialogOpen((open) => !open);
        return;
      }

      if (dialogOpenRef.current) return;
      if (!enabledRef.current) return;
      if (hasOpenBlockingOverlay(overlayRoot)) return;

      if (key === "Escape") {
        matcherRef.current?.reset();
        return;
      }

      const result = matcherRef.current?.dispatch(
        key,
        Array.from(registryRef.current.values()).flat(),
      );
      if (result === "pending") {
        event.preventDefault();
        return;
      }
      if (result) {
        event.preventDefault();
        result.onTrigger?.();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const value = useMemo<WorkspaceShortcutsContextValue>(
    () => ({
      closeDialog,
      dialogOpen,
      enabled,
      openDialog,
      pendingPrefix,
      register,
      resetPending,
      setEnabled,
      shortcuts,
      unregister,
    }),
    [
      closeDialog,
      dialogOpen,
      enabled,
      openDialog,
      pendingPrefix,
      register,
      resetPending,
      setEnabled,
      shortcuts,
      unregister,
    ],
  );

  return (
    <WorkspaceShortcutsContext.Provider value={value}>
      {children}
      <ShortcutChordIndicator pendingPrefix={pendingPrefix} shortcuts={shortcuts} />
      {dialogOpen ? (
        <LazyKeyboardShortcutsDialog
          enabled={enabled}
          onEnabledChange={setEnabled}
          onOpenChange={(open) => setDialogOpen(open)}
          open={dialogOpen}
          shortcuts={shortcuts}
        />
      ) : null}
    </WorkspaceShortcutsContext.Provider>
  );
}
