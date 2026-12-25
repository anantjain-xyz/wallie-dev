"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import {
  canGuardHistoryTraversal,
  useHistoryTraversalGuard,
} from "@/components/app-shell/history-traversal-guard";
import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";

/**
 * Page-level leave guard for a `?factory=` Factory page whose sections save on
 * their own. Unsaved edits survive only while the page is open, so while
 * `dirty` it asks before a reload, a link to another page or factory, a sidebar
 * navigation, or browser Back/Forward drops them. Switching factories through
 * the page's picker is guarded separately by `FactoryDefinitionSwitch`.
 *
 * Render the returned `dialog`, and show `historyNotice` when it is not empty.
 */
export function useFactoryPageLeaveGuard(
  dirty: boolean,
  factoryId: string,
  { description }: { description: string },
) {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const { confirmDiscard, dialog } = useDiscardChangesDialog();
  const [returnFailed, setReturnFailed] = useState(false);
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

  useEffect(() => {
    if (!dirty) return;
    function warnOnUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function guardLink(event: MouseEvent) {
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
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const destination = new URL(link.href);
      if (destination.origin !== window.location.origin) return;
      if (
        destination.pathname === window.location.pathname &&
        (destination.searchParams.get("factory") ?? factoryId) === factoryId
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const href = destination.pathname + destination.search + destination.hash;
      confirmLeave(() => {
        startNavigation(href);
        router.push(href);
      });
    }
    window.addEventListener("beforeunload", warnOnUnload);
    document.addEventListener("click", guardLink, true);
    const unregisterGuard = registerWorkspaceNavigationGuard(confirmLeave);
    return () => {
      unregisterGuard();
      window.removeEventListener("beforeunload", warnOnUnload);
      document.removeEventListener("click", guardLink, true);
    };
  }, [confirmLeave, dirty, factoryId, router, startNavigation]);

  useHistoryTraversalGuard(dirty, {
    isDirty: () => dirty,
    onHold(traverse) {
      setReturnFailed(false);
      confirmLeave(() => void traverse().catch(() => setReturnFailed(true)));
    },
    onReturnFailed: () => setReturnFailed(true),
  });

  let historyNotice = "";
  if (dirty && returnFailed) {
    historyNotice =
      "Could not move through browser history. Your edits are still here; save them before leaving.";
  } else if (dirty && !canGuardHistoryTraversal()) {
    historyNotice = "Save your edits before using Back or Forward. This browser may not warn you.";
  }
  return { dialog, historyNotice };
}
