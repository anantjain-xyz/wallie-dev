"use client";

import { useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { sessionSubmitShortcutHint } from "@/features/sessions/session-submit-shortcut";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";

const subscribeToNothing = () => () => undefined;

function ShortcutRows({ shortcuts }: { shortcuts: readonly RegisteredShortcut[] }) {
  return (
    <dl className="mt-1 divide-y divide-border">
      {shortcuts.map((shortcut) => (
        <div className="flex items-center justify-between gap-4 py-1.5" key={shortcut.id}>
          <dt className="min-w-0 text-sm text-foreground">{shortcut.label}</dt>
          <dd className="shrink-0">
            <ShortcutHint accessible alwaysVisible keys={shortcut.keys} tone="dialog" />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ShortcutSection({
  shortcuts,
  title,
}: {
  shortcuts: readonly RegisteredShortcut[];
  title: string;
}) {
  if (shortcuts.length === 0) return null;
  return (
    <section>
      <h3 className="type-label tracking-wide text-muted uppercase">{title}</h3>
      <ShortcutRows shortcuts={shortcuts} />
    </section>
  );
}

export function KeyboardShortcutsDialog({
  enabled,
  onEnabledChange,
  onOpenChange,
  open,
  shortcuts,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  shortcuts: readonly RegisteredShortcut[];
}) {
  const submitHint = useSyncExternalStore(
    subscribeToNothing,
    () => sessionSubmitShortcutHint(navigator.platform),
    () => null,
  );
  // The dialog opens from state rather than a DialogTrigger, so Radix has no
  // trigger to restore focus to. Remember the element that was focused before
  // the dialog mounted and restore it on close.
  const [previouslyFocused] = useState<HTMLElement | null>(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );

  const page = shortcuts.filter((shortcut) => shortcut.section === "page");
  const actions = shortcuts.filter((shortcut) => shortcut.section === "actions");
  const navigation = shortcuts.filter((shortcut) => shortcut.section === "navigation");
  const dialogActions: RegisteredShortcut[] = [
    ...(submitHint
      ? [
          {
            ariaKeyShortcuts: "Meta+Enter Control+Enter",
            id: "submit-form",
            keys: [submitHint],
            label: "Start session / Queue rerun",
            section: "dialogs" as const,
            sequence: ["Enter"],
          },
        ]
      : []),
    {
      ariaKeyShortcuts: "Escape",
      id: "close-dialog",
      keys: ["Esc"],
      label: "Close dialog or menu",
      section: "dialogs",
      sequence: ["Escape"],
    },
  ];

  const actionRows = actions.some((shortcut) => shortcut.sequence[0] === "?")
    ? actions
    : [
        ...actions,
        {
          ariaKeyShortcuts: "?",
          id: "keyboard-shortcuts",
          keys: ["?"],
          label: "Keyboard shortcuts",
          section: "actions" as const,
          sequence: ["?"],
        },
      ];

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        bodyClassName="-mx-1 min-h-0 max-h-[min(70svh,32rem)] space-y-4 overflow-x-hidden overflow-y-auto overscroll-contain px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        className="flex flex-col overflow-hidden"
        data-wallie-shortcuts-dialog=""
        onCloseAutoFocus={(event) => {
          if (!previouslyFocused?.isConnected) return;
          event.preventDefault();
          previouslyFocused.focus({ preventScroll: true });
        }}
        title="Keyboard shortcuts"
      >
        <ShortcutSection shortcuts={page} title="On this page" />
        <ShortcutSection shortcuts={actionRows} title="Actions" />
        <ShortcutSection shortcuts={navigation} title="Navigation" />
        <ShortcutSection shortcuts={dialogActions} title="Dialogs & forms" />
        <div className="border-t border-border pt-3">
          <label className="flex items-start gap-2.5 text-sm text-foreground">
            <input
              checked={enabled}
              className="mt-0.5 size-4 accent-[var(--accent)]"
              onChange={(event) => onEnabledChange(event.target.checked)}
              type="checkbox"
            />
            <span>
              <span className="font-medium">Single-key shortcuts</span>
              <span className="block text-xs text-muted">
                Turn off if single-key shortcuts conflict with assistive technology.
              </span>
            </span>
          </label>
        </div>
        <DialogFooter>
          <Button className="ui-button" onClick={() => onOpenChange(false)} type="button">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
