"use client";

import { useEffect } from "react";

/** Asks before a reload or tab close while `active`, so unsaved edits are not lost silently. */
export function useUnloadWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    function warnOnUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warnOnUnload);
    return () => window.removeEventListener("beforeunload", warnOnUnload);
  }, [active]);
}
