"use client";

import { useState } from "react";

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
  // Discard the override for good once the server value moves past its base,
  // so a later server value that happens to equal the old base can't revive it.
  if (override && !Object.is(override.base, server)) setOverride(null);
  const value = override && Object.is(override.base, server) ? override.value : server;

  // `server` comes from the render that created these handlers. If a newer
  // server value has landed since, the override's stale base drops it and the
  // newer server value shows, which is what we want.
  function apply(next: T | ((current: T) => T)) {
    setOverride((previous) => {
      const current = previous && Object.is(previous.base, server) ? previous.value : server;
      const resolved = typeof next === "function" ? (next as (current: T) => T)(current) : next;
      return { base: server, value: resolved };
    });
  }

  /** Restores a value captured before an optimistic change. */
  function restore(previous: T) {
    setOverride(Object.is(previous, server) ? null : { base: server, value: previous });
  }

  return [value, apply, restore] as const;
}
