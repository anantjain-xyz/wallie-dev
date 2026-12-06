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

import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";

const LazyWorkspaceShortcutsRuntime = dynamic(
  () =>
    import("@/components/app-shell/workspace-shortcuts-runtime").then(
      (module) => module.WorkspaceShortcutsRuntime,
    ),
  { loading: () => null, ssr: false },
);

const SHORTCUTS_ENABLED_STORAGE_KEY = "wallie:shortcuts-enabled:v1";

const enabledListeners = new Set<() => void>();

// Keeps the toggle working when storage is unavailable (private mode, blocked
// storage, quota errors). Only used as the source of truth after a failed write.
let memoryEnabled: boolean | null = null;
let memoryOnly = false;

function readStoredEnabled() {
  if (memoryOnly && memoryEnabled !== null) return memoryEnabled;
  try {
    return window.localStorage.getItem(SHORTCUTS_ENABLED_STORAGE_KEY) !== "0";
  } catch {
    return memoryEnabled ?? true;
  }
}

function subscribeEnabled(listener: () => void) {
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
  };
}

function writeStoredEnabled(enabled: boolean) {
  memoryEnabled = enabled;
  try {
    window.localStorage.setItem(SHORTCUTS_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
    memoryOnly = false;
  } catch {
    // Fall back to the in-memory snapshot when storage is blocked.
    memoryOnly = true;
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

export type ShellShortcutDestination = {
  href?: string;
  id: string;
  label: string;
};

export type ShellShortcutSource = {
  createDisabledReason?: string;
  destinations: readonly ShellShortcutDestination[];
  hrefs: { board?: string; list?: string; runs?: string };
  onNavigate: (href: string) => void;
  onNewSession: () => void;
  tabs: readonly { active: boolean; href: string; label: string }[];
};

let shellSource: ShellShortcutSource | undefined;
let shellSourceOwner: symbol | null = null;
const shellSourceListeners = new Set<() => void>();

function publishShellSource() {
  for (const listener of shellSourceListeners) listener();
}

function subscribeShellSource(listener: () => void) {
  shellSourceListeners.add(listener);
  return () => {
    shellSourceListeners.delete(listener);
  };
}

function readShellSource() {
  return shellSource;
}

function readServerShellSource() {
  return undefined;
}

export function useWorkspaceShellShortcuts(source: ShellShortcutSource) {
  const ownerRef = useRef<symbol | null>(null);

  useEffect(() => {
    ownerRef.current ??= Symbol("shell-shortcuts");
    shellSourceOwner = ownerRef.current;
    shellSource = source;
    publishShellSource();
  }, [source]);

  useEffect(() => {
    const owner = (ownerRef.current ??= Symbol("shell-shortcuts"));
    return () => {
      if (shellSourceOwner !== owner) return;
      shellSourceOwner = null;
      shellSource = undefined;
      publishShellSource();
    };
  }, []);
}

export type WorkspaceShortcutsContextValue = {
  openDialog: () => void;
  closeDialog: () => void;
  register: (sourceId: string, shortcuts: readonly RegisteredShortcut[]) => void;
  unregister: (sourceId: string) => void;
  resetPending: () => void;
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  setPageShortcutsSuspended: (suspended: boolean) => void;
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

export function WorkspaceShortcutsProvider({
  children,
  pathname,
  shellShortcuts,
  shortcuts: providedShortcuts,
}: {
  children: ReactNode;
  pathname?: string;
  shellShortcuts?: ShellShortcutSource;
  shortcuts?: readonly RegisteredShortcut[];
}) {
  const registryRef = useRef<Map<string, readonly RegisteredShortcut[]>>(new Map());
  const signaturesRef = useRef<Map<string, string>>(new Map());
  const [shortcuts, setShortcuts] = useState<readonly RegisteredShortcut[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pendingPrefix, setPendingPrefix] = useState<string | null>(null);
  const [pageShortcutsSuspended, setPageShortcutsSuspended] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const enabled = useSyncExternalStore(subscribeEnabled, readStoredEnabled, () => true);
  const storedShellShortcuts = useSyncExternalStore(
    subscribeShellSource,
    readShellSource,
    readServerShellSource,
  );

  const publish = useCallback(() => {
    setShortcuts(Array.from(registryRef.current.values()).flat());
  }, []);

  const getShortcuts = useCallback(() => Array.from(registryRef.current.values()).flat(), []);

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

  const registerShell = useCallback(
    (next: readonly RegisteredShortcut[]) => register("shell", next),
    [register],
  );
  const unregisterShell = useCallback(() => unregister("shell"), [unregister]);

  const openDialog = useCallback(() => {
    setResetToken((token) => token + 1);
    setDialogOpen(true);
  }, []);
  const closeDialog = useCallback(() => setDialogOpen(false), []);
  const resetPending = useCallback(() => setResetToken((token) => token + 1), []);
  const setEnabled = useCallback((value: boolean) => writeStoredEnabled(value), []);

  const providedLatest = useRef<readonly RegisteredShortcut[]>(providedShortcuts ?? []);

  useEffect(() => {
    providedLatest.current = providedShortcuts ?? [];
    if (providedShortcuts) {
      register("provided", providedShortcuts);
    } else {
      unregister("provided");
    }
  }, [providedShortcuts, register, unregister]);

  useEffect(() => {
    if (providedLatest.current.length > 0) register("provided", providedLatest.current);
    return () => unregister("provided");
  }, [register, unregister]);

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
      setPageShortcutsSuspended,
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
      <LazyWorkspaceShortcutsRuntime
        dialogOpen={dialogOpen}
        enabled={enabled}
        getShortcuts={getShortcuts}
        onDialogOpenChange={setDialogOpen}
        onEnabledChange={setEnabled}
        onPendingChange={setPendingPrefix}
        onRegisterShell={registerShell}
        onUnregisterShell={unregisterShell}
        pageShortcutsSuspended={pageShortcutsSuspended}
        pathname={pathname}
        pendingPrefix={pendingPrefix}
        resetToken={resetToken}
        shellShortcuts={shellShortcuts ?? storedShellShortcuts}
        shortcuts={shortcuts}
      />
    </WorkspaceShortcutsContext.Provider>
  );
}
