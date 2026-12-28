"use client";

import { useRef, useState } from "react";

/** Names the one action that is running, and refuses a second one before React re-renders. */
export function useBusyAction<T extends string>() {
  const [busyAction, setBusyAction] = useState<T | null>(null);
  const running = useRef(false);

  function beginAction(action: T) {
    if (running.current) return false;
    running.current = true;
    setBusyAction(action);
    return true;
  }

  function finishAction() {
    running.current = false;
    setBusyAction(null);
  }

  return { beginAction, busyAction, finishAction };
}
