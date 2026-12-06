"use client";

import { useEffect, useMemo, useRef } from "react";

import { KeyboardShortcutsDialog } from "@/components/app-shell/keyboard-shortcuts-dialog";
import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import type { ShellShortcutSource } from "@/components/app-shell/workspace-shortcuts-context";
import {
  hasOpenBlockingOverlay,
  isEditableShortcutTarget,
  isShortcutEnabled,
  normalizeShortcutKey,
  shouldIgnoreShortcutEvent,
  shortcutAriaKeyShortcuts,
  WorkspaceShortcutMatcher,
  type RegisteredShortcut,
} from "@/components/app-shell/workspace-shortcuts";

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
            <ShortcutHint
              accessible
              alwaysVisible
              keys={[shortcut.keys[1] ?? shortcut.sequence[1]]}
              label={`Shortcut: ${shortcut.keys.join(" then ")}`}
            />
            <span>{shortcut.label}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

const DESTINATION_SHORTCUTS: Record<string, readonly string[]> = {
  factory: ["G", "F"],
  inbox: ["G", "I"],
  insights: ["G", "N"],
  sessions: ["G", "S"],
  settings: ["G", ","],
};

function buildShellShortcuts(source: ShellShortcutSource): RegisteredShortcut[] {
  const destinationShortcut = (
    id: string,
    label: string,
    keys: readonly string[],
    href: string | undefined,
  ): RegisteredShortcut => {
    const sequence = keys.map((key) => key.toLowerCase());
    return {
      ariaKeyShortcuts: shortcutAriaKeyShortcuts(sequence),
      id,
      keys,
      label,
      onTrigger: href ? () => source.onNavigate(href) : undefined,
      section: "navigation",
      sequence,
    };
  };
  const shortcuts: RegisteredShortcut[] = [
    {
      ariaKeyShortcuts: "c",
      enabled: !source.createDisabledReason,
      id: "new-session",
      keys: ["C"],
      label: "New session",
      onTrigger: source.onNewSession,
      section: "actions",
      sequence: ["c"],
    },
  ];
  for (const destination of source.destinations) {
    const keys = DESTINATION_SHORTCUTS[destination.id];
    if (!keys) continue;
    shortcuts.push(
      destinationShortcut(`nav-${destination.id}`, destination.label, keys, destination.href),
    );
  }
  shortcuts.push(
    destinationShortcut("nav-board", "Sessions Board", ["G", "B"], source.hrefs.board),
    destinationShortcut("nav-list", "Sessions List", ["G", "L"], source.hrefs.list),
    destinationShortcut("nav-runs", "Runs", ["G", "R"], source.hrefs.runs),
  );
  if (source.tabs.length > 1) {
    const activeIndex = source.tabs.findIndex((tab) => tab.active);
    const previous = activeIndex > 0 ? source.tabs[activeIndex - 1] : undefined;
    const next = activeIndex >= 0 ? source.tabs[activeIndex + 1] : undefined;
    shortcuts.push(
      {
        ariaKeyShortcuts: "[",
        enabled: Boolean(previous),
        id: "previous-tab",
        keys: ["["],
        label: "Previous tab",
        onTrigger: previous ? () => source.onNavigate(previous.href) : undefined,
        section: "page",
        sequence: ["["],
      },
      {
        ariaKeyShortcuts: "]",
        enabled: Boolean(next),
        id: "next-tab",
        keys: ["]"],
        label: "Next tab",
        onTrigger: next ? () => source.onNavigate(next.href) : undefined,
        section: "page",
        sequence: ["]"],
      },
    );
  }
  return shortcuts;
}

export function WorkspaceShortcutsRuntime({
  dialogOpen,
  enabled,
  getShortcuts,
  onDialogOpenChange,
  onEnabledChange,
  onPendingChange,
  onRegisterShell,
  onUnregisterShell,
  pageShortcutsSuspended,
  pathname,
  pendingPrefix,
  resetToken,
  shellShortcuts,
  shortcuts,
}: {
  dialogOpen: boolean;
  enabled: boolean;
  getShortcuts: () => readonly RegisteredShortcut[];
  onDialogOpenChange: (open: boolean) => void;
  onEnabledChange: (enabled: boolean) => void;
  onPendingChange: (pending: string | null) => void;
  onRegisterShell: (shortcuts: readonly RegisteredShortcut[]) => void;
  onUnregisterShell: () => void;
  pageShortcutsSuspended: boolean;
  pathname?: string;
  pendingPrefix: string | null;
  resetToken: number;
  shellShortcuts?: ShellShortcutSource;
  shortcuts: readonly RegisteredShortcut[];
}) {
  const latest = useRef({
    dialogOpen,
    enabled,
    getShortcuts,
    onDialogOpenChange,
    onPendingChange,
    pageShortcutsSuspended,
    pathname,
    shortcuts,
  });
  useEffect(() => {
    latest.current = {
      dialogOpen,
      enabled,
      getShortcuts,
      onDialogOpenChange,
      onPendingChange,
      pageShortcutsSuspended,
      pathname,
      shortcuts,
    };
  });
  const builtShellShortcuts = useMemo(
    () => (shellShortcuts ? buildShellShortcuts(shellShortcuts) : null),
    [shellShortcuts],
  );
  useEffect(() => {
    if (builtShellShortcuts) {
      onRegisterShell(builtShellShortcuts);
    } else {
      onUnregisterShell();
    }
  }, [builtShellShortcuts, onRegisterShell, onUnregisterShell]);

  const visibleShortcuts = useMemo(
    () =>
      pageShortcutsSuspended
        ? shortcuts.filter((shortcut) => shortcut.section !== "page")
        : shortcuts,
    [pageShortcutsSuspended, shortcuts],
  );

  const matcherRef = useRef<WorkspaceShortcutMatcher | null>(null);
  useEffect(() => {
    matcherRef.current = new WorkspaceShortcutMatcher({
      onPendingChange: (pending) => latest.current.onPendingChange(pending),
    });
    return () => {
      matcherRef.current?.reset();
      matcherRef.current = null;
    };
  }, []);

  useEffect(() => {
    matcherRef.current?.reset();
  }, [pathname, resetToken]);

  useEffect(() => {
    if (dialogOpen) matcherRef.current?.reset();
  }, [dialogOpen]);

  useEffect(() => {
    const clear = () => matcherRef.current?.reset();
    window.addEventListener("blur", clear);
    return () => window.removeEventListener("blur", clear);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (latest.current.pathname && !latest.current.pathname.startsWith("/w/")) return;
      if (shouldIgnoreShortcutEvent(event)) return;
      if (isEditableShortcutTarget(event.target)) return;

      const key = normalizeShortcutKey(event);
      const overlayRoot = document.getElementById(OVERLAY_ROOT_ID);

      if (key === "?") {
        if (hasOpenBlockingOverlay(overlayRoot, { allowShortcutsDialog: true })) return;
        event.preventDefault();
        matcherRef.current?.reset();
        latest.current.onDialogOpenChange(!latest.current.dialogOpen);
        return;
      }

      if (latest.current.dialogOpen) return;
      if (!latest.current.enabled) return;
      if (hasOpenBlockingOverlay(overlayRoot)) return;

      if (key === "Escape") {
        matcherRef.current?.reset();
        return;
      }

      const registered = latest.current.getShortcuts();
      const dispatchable = latest.current.pageShortcutsSuspended
        ? registered.filter((shortcut) => shortcut.section !== "page")
        : registered;
      const result = matcherRef.current?.dispatch(key, dispatchable);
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

  return (
    <>
      <span data-shortcuts-runtime="" hidden />
      <ShortcutChordIndicator pendingPrefix={pendingPrefix} shortcuts={visibleShortcuts} />
      {dialogOpen ? (
        <KeyboardShortcutsDialog
          enabled={enabled}
          onEnabledChange={onEnabledChange}
          onOpenChange={onDialogOpenChange}
          open={dialogOpen}
          shortcuts={visibleShortcuts}
        />
      ) : null}
    </>
  );
}
