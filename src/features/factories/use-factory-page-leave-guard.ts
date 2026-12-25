"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent } from "react";

import { useHistoryLeaveGuard } from "@/components/app-shell/history-traversal-guard";
import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";

/** Whether following a same-tab link leaves the editor, and so its edits, on screen. */
type KeepsEdits = (destination: URL, link: HTMLAnchorElement) => boolean;

/** A link to this same page and query, at most to another section of it. */
export function isSamePageLink(destination: URL) {
  return (
    destination.pathname === window.location.pathname &&
    destination.search === window.location.search
  );
}

/** A link to this same page for the factory it already shows. */
export function isSameFactoryPageLink(destination: URL, factoryId: string) {
  return (
    destination.pathname === window.location.pathname &&
    (destination.searchParams.get("factory") ?? factoryId) === factoryId
  );
}

/** Whether a form whose fields React does not control differs from what it started with. */
export function hasFieldEdits(form: HTMLFormElement) {
  return [...form.elements].some(
    (field) =>
      (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
      field.value !== field.defaultValue,
  );
}

/**
 * While `dirty`, asks through `confirmLeave` before a link, a sidebar or shortcut
 * navigation, or browser Back/Forward drops the page's unsaved edits, and lets the
 * browser ask before a reload or close. `confirmLeave` gets the held navigation and the
 * control that started it, and runs the navigation once the person discards the edits.
 * A control marked `data-guarded-factory-link` asks for itself.
 *
 * Show the returned notice when it is not empty.
 */
export function usePageLeaveGuard(
  dirty: boolean,
  {
    confirmLeave,
    keepsEdits,
  }: {
    confirmLeave: (leave: () => void, trigger?: HTMLElement | null) => void;
    keepsEdits: KeepsEdits;
  },
) {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const ask = useEffectEvent(confirmLeave);
  const guardLink = useEffectEvent((event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !(event.target instanceof Element)
    )
      return;
    const link = event.target.closest("a[href]");
    if (
      !(link instanceof HTMLAnchorElement) ||
      link.hasAttribute("data-guarded-factory-link") ||
      link.hasAttribute("download") ||
      (link.target && link.target !== "_self")
    )
      return;
    const destination = new URL(link.href);
    if (destination.origin !== window.location.origin || keepsEdits(destination, link)) return;
    event.preventDefault();
    event.stopPropagation();
    const href = destination.pathname + destination.search + destination.hash;
    confirmLeave(() => {
      startNavigation(href);
      router.push(href);
    }, link);
  });

  useEffect(() => {
    if (!dirty) return;
    function warnOnUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    const onClick = (event: MouseEvent) => guardLink(event);
    window.addEventListener("beforeunload", warnOnUnload);
    document.addEventListener("click", onClick, true);
    const unregisterGuard = registerWorkspaceNavigationGuard((leave, trigger) =>
      ask(leave, trigger),
    );
    return () => {
      unregisterGuard();
      window.removeEventListener("beforeunload", warnOnUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  return useHistoryLeaveGuard(dirty, confirmLeave);
}

/**
 * `usePageLeaveGuard` with its own dialog, for a `?factory=` Factory page. By default a
 * link to the same page and factory is not a way off it; pass `keepsEdits` when such a
 * link can close the editor. Switching factories through the page's picker is guarded
 * separately by `FactoryDefinitionSwitch`.
 *
 * Render the returned `dialog`, and show `historyNotice` when it is not empty.
 */
export function useFactoryPageLeaveGuard(
  dirty: boolean,
  factoryId: string,
  { description, keepsEdits }: { description: string; keepsEdits?: KeepsEdits },
) {
  const { confirmDiscard, dialog } = useDiscardChangesDialog();
  const confirmLeave = useCallback(
    (leave: () => void) =>
      confirmDiscard({
        actionLabel: "Discard and leave",
        description,
        onDiscard: leave,
        title: "Leave without saving?",
      }),
    [confirmDiscard, description],
  );
  const historyNotice = usePageLeaveGuard(dirty, {
    confirmLeave,
    keepsEdits: keepsEdits ?? ((destination) => isSameFactoryPageLink(destination, factoryId)),
  });
  return { dialog, historyNotice };
}
