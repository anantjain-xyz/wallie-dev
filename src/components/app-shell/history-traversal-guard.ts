"use client";

import { useEffect, useRef, useState } from "react";

type HistoryEntry = { key: string; url: string | null };
type HistoryNavigationEvent = Event & {
  destination?: HistoryEntry & { sameDocument: boolean };
  navigationType?: string;
};
type NavigationHistory = EventTarget & {
  currentEntry: HistoryEntry | null;
  traverseTo: (key: string) => { committed: Promise<unknown>; finished: Promise<unknown> };
};

export type HistoryTraversalHandlers = {
  /** Whether the page still holds unsaved edits; read when each history event arrives. */
  isDirty: () => boolean;
  /**
   * Back or Forward to another route was held on the edited entry. Ask the user;
   * `traverse` replays the exact history move and rejects if the browser refuses.
   */
  onHold: (traverse: () => Promise<void>) => void;
  /** A move that could not be cancelled is being walked back to the edited entry. */
  onReturning?: () => void;
  /** Walking back failed: the edits are still on screen but history moved on. */
  onReturnFailed: () => void;
};

function navigationHistory() {
  const history = (window as Window & { navigation?: NavigationHistory }).navigation;
  return typeof history?.traverseTo === "function" ? history : undefined;
}

/** Whether this browser exposes the history entries that the traversal guard needs. */
export function canGuardHistoryTraversal() {
  return Boolean(navigationHistory()?.currentEntry);
}

function sameRoute(from: HistoryEntry, to: HistoryEntry) {
  return (
    from.url !== null && to.url !== null && from.url.split("#", 1)[0] === to.url.split("#", 1)[0]
  );
}

async function traverse(history: NavigationHistory, key: string) {
  const { committed, finished } = history.traverseTo(key);
  await Promise.all([committed, finished]);
}

/**
 * Same-document Back and Forward fire neither `beforeunload` nor a link click.
 * While `dirty`, hold a cancelable traversal (Navigation API `navigate`) or walk an
 * uncancelable one back to the edited entry (`popstate`), then ask through `onHold`.
 * Hash and same-route push/replace entries keep counting as the edited entry.
 */
export function useHistoryTraversalGuard(dirty: boolean, handlers: HistoryTraversalHandlers) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!dirty) return;
    const history = navigationHistory();
    if (!history) return;
    let draftEntry = history.currentEntry;
    let active = true;
    let returning = 0;
    let request = 0;
    let replaying = false;
    const isDirty = () => handlersRef.current.isDirty();

    function replay(key: string) {
      replaying = true;
      return traverse(history!, key).finally(() => {
        replaying = false;
      });
    }

    function updateDraftEntry(event: Event) {
      const type = (event as Event & { navigationType?: string }).navigationType;
      const current = history!.currentEntry;
      if (
        !returning &&
        draftEntry &&
        current &&
        (type === "push" || type === "replace") &&
        sameRoute(draftEntry, current)
      ) {
        draftEntry = current;
      }
    }

    function holdHistory(event: HistoryNavigationEvent) {
      const { destination: target } = event;
      if (
        replaying ||
        !isDirty() ||
        !draftEntry ||
        returning ||
        !event.cancelable ||
        event.navigationType !== "traverse" ||
        !target?.sameDocument ||
        sameRoute(draftEntry, target)
      )
        return;
      event.preventDefault();
      handlersRef.current.onHold(() => replay(target.key));
    }

    function followHistory(event: PopStateEvent) {
      const target = history!.currentEntry;
      if (replaying || !isDirty() || !draftEntry || !target) return;
      if (target.key === draftEntry.key) {
        if (returning) event.stopImmediatePropagation();
        return;
      }
      if (!returning && sameRoute(draftEntry, target)) {
        draftEntry = target;
        return;
      }
      event.stopImmediatePropagation();
      const draftKey = draftEntry.key;
      const attempt = ++request;
      returning = attempt;
      handlersRef.current.onReturning?.();
      void traverse(history!, draftKey).then(
        () => {
          if (!active || returning !== attempt) return;
          returning = 0;
          if (!isDirty() || history!.currentEntry?.key !== draftKey) return;
          handlersRef.current.onHold(() => replay(target.key));
        },
        () => {
          if (!active || returning !== attempt) return;
          returning = 0;
          handlersRef.current.onReturnFailed();
        },
      );
    }

    history.addEventListener("navigate", holdHistory);
    history.addEventListener("currententrychange", updateDraftEntry);
    window.addEventListener("popstate", followHistory, true);
    return () => {
      active = false;
      history.removeEventListener("navigate", holdHistory);
      history.removeEventListener("currententrychange", updateDraftEntry);
      window.removeEventListener("popstate", followHistory, true);
    };
  }, [dirty]);
}

/**
 * `useHistoryTraversalGuard` for a page that asks before every other way of leaving:
 * a held Back or Forward goes through the same `confirmLeave`.
 *
 * Show the returned notice when it is not empty.
 */
export function useHistoryLeaveGuard(dirty: boolean, confirmLeave: (leave: () => void) => void) {
  const [returnFailed, setReturnFailed] = useState(false);

  useHistoryTraversalGuard(dirty, {
    isDirty: () => dirty,
    onHold(traverse) {
      setReturnFailed(false);
      confirmLeave(() => void traverse().catch(() => setReturnFailed(true)));
    },
    onReturnFailed: () => setReturnFailed(true),
  });

  if (dirty && returnFailed) {
    return "Could not move through browser history. Your edits are still here; save them before leaving.";
  }
  if (dirty && !canGuardHistoryTraversal()) {
    return "Save your edits before using Back or Forward. This browser may not warn you.";
  }
  return "";
}
