"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import {
  createContext,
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
  { ssr: false },
);

const ENABLED_STORAGE_KEY = "wallie:shortcuts-enabled:v1";
const enabledListeners = new Set<() => void>();

// Keeps the toggle working when storage is unavailable (private mode, blocked
// storage, quota errors). Only used as the source of truth after a failed write.
let memoryEnabled: boolean | null = null;
let memoryOnly = false;

function readStoredEnabled() {
  if (memoryOnly && memoryEnabled !== null) return memoryEnabled;
  try {
    return window.localStorage.getItem(ENABLED_STORAGE_KEY) !== "0";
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
    window.localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? "1" : "0");
    memoryOnly = false;
  } catch {
    memoryOnly = true;
  }
  for (const listener of enabledListeners) listener();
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

export type WorkspaceShortcutsStore = {
  dialogOpen: boolean;
  emit: () => void;
  entries: Map<string, readonly RegisteredShortcut[]>;
  listeners: Set<() => void>;
  openDialog: () => void;
  resetToken: number;
  setPageShortcutsSuspended: (suspended: boolean) => void;
  shell: ShellShortcutSource | undefined;
  shellOwner: symbol | null;
  suspended: boolean;
};

function createStore(): WorkspaceShortcutsStore {
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const store: WorkspaceShortcutsStore = {
    dialogOpen: false,
    emit,
    entries: new Map(),
    listeners,
    openDialog: () => {
      store.resetToken += 1;
      store.dialogOpen = true;
      emit();
    },
    resetToken: 0,
    setPageShortcutsSuspended: (suspended) => {
      if (store.suspended === suspended) return;
      store.suspended = suspended;
      emit();
    },
    shell: undefined,
    shellOwner: null,
    suspended: false,
  };
  return store;
}

export type WorkspaceShortcutsContextValue = {
  enabled: boolean;
  openDialog: () => void;
  setEnabled: (enabled: boolean) => void;
  setPageShortcutsSuspended: (suspended: boolean) => void;
  store: WorkspaceShortcutsStore;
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
  const store = useContext(WorkspaceShortcutsContext)?.store;

  useEffect(() => {
    if (!store) return;
    store.entries.set(sourceId, shortcuts);
    store.emit();
  }, [shortcuts, sourceId, store]);

  useEffect(() => {
    if (!store) return;
    return () => {
      if (store.entries.delete(sourceId)) store.emit();
    };
  }, [sourceId, store]);
}

export function useWorkspaceShellShortcuts(source: ShellShortcutSource) {
  const store = useContext(WorkspaceShortcutsContext)?.store;
  const ownerRef = useRef<symbol | null>(null);

  useEffect(() => {
    if (!store) return;
    ownerRef.current ??= Symbol();
    store.shellOwner = ownerRef.current;
    store.shell = source;
    store.emit();
  }, [source, store]);

  useEffect(() => {
    if (!store) return;
    return () => {
      if (store.shellOwner !== ownerRef.current) return;
      store.shellOwner = null;
      store.shell = undefined;
      store.emit();
    };
  }, [store]);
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
  const [store] = useState(createStore);
  const enabled = useSyncExternalStore(subscribeEnabled, readStoredEnabled, () => true);

  useEffect(() => {
    if (providedShortcuts) {
      store.entries.set("provided", providedShortcuts);
    } else {
      store.entries.delete("provided");
    }
    store.emit();
  }, [providedShortcuts, store]);

  useEffect(
    () => () => {
      store.entries.delete("provided");
    },
    [store],
  );

  const value = useMemo<WorkspaceShortcutsContextValue>(
    () => ({
      enabled,
      openDialog: store.openDialog,
      setEnabled: writeStoredEnabled,
      setPageShortcutsSuspended: store.setPageShortcutsSuspended,
      store,
    }),
    [enabled, store],
  );

  return (
    <WorkspaceShortcutsContext.Provider value={value}>
      {children}
      <LazyWorkspaceShortcutsRuntime
        enabled={enabled}
        onEnabledChange={writeStoredEnabled}
        pathname={pathname}
        shellShortcuts={shellShortcuts}
        store={store}
      />
    </WorkspaceShortcutsContext.Provider>
  );
}

export function WorkspaceShortcutsRoot({ children }: { children: ReactNode }) {
  return (
    <WorkspaceShortcutsProvider pathname={usePathname()}>{children}</WorkspaceShortcutsProvider>
  );
}
