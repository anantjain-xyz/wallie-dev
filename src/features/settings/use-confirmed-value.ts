"use client";

import { useLayoutEffect, useRef, useState } from "react";

type Override<T> = { base: T; value: T };

/**
 * Shows a locally known value (optimistic or server-confirmed) on top of a
 * server-rendered prop until the server prop itself changes.
 *
 * Saves call `router.refresh()` to update the rest of the page, but that
 * re-renders the whole server tree and can take a while. Instead of holding
 * the control busy until it lands, apply the saved value here and let the
 * refresh run in the background. As soon as a new server value arrives (a new
 * primitive or a new object reference from the RSC payload), it wins and the
 * override is dropped.
 */
export function useConfirmedValue<T>(server: T) {
  const [override, setOverride] = useState<Override<T> | null>(null);
  // Handlers can outlive the render that made them: a save's success callback
  // runs after its request, and a refresh from an earlier save may have landed
  // by then. They read the latest server value from here, so a confirmation is
  // always based on what is on screen now.
  const latestServer = useRef(server);
  useLayoutEffect(() => {
    latestServer.current = server;
  }, [server]);
  // Discard the override for good once the server value moves past its base,
  // so a later server value that happens to equal the old base can't revive it.
  if (override && !Object.is(override.base, server)) setOverride(null);
  const value = override && Object.is(override.base, server) ? override.value : server;

  function apply(next: T | ((current: T) => T)) {
    const base = latestServer.current;
    setOverride((previous) => {
      const current = previous && Object.is(previous.base, base) ? previous.value : base;
      const resolved = typeof next === "function" ? (next as (current: T) => T)(current) : next;
      return { base, value: resolved };
    });
  }

  /** Restores a value captured before an optimistic change. */
  function restore(previous: T) {
    const base = latestServer.current;
    setOverride(Object.is(previous, base) ? null : { base, value: previous });
  }

  return [value, apply, restore] as const;
}
