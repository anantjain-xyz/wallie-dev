"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, useTransition } from "react";

type Saved<T> = { base: T; value: T };

function same<T>(left: T, right: T) {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) =>
      Object.is((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

/**
 * Applies the value a save returned, then refreshes the page in the background.
 *
 * Controls that guard writes with an expected revision used to stay busy until
 * `router.refresh()` delivered the new revision. The save response already
 * carries it, so the control can show it and unlock at once while the rest of
 * the page catches up.
 *
 * The saved value stays until every refresh this hook started has landed and
 * the server value has moved past the one the save was based on. Refreshes run
 * in order, so an earlier refresh that read the database before a later save
 * can land in between; holding the saved value until all of them settle keeps
 * that stale read from bringing back an old revision.
 */
export function useSavedValue<T>(server: T) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [saved, setSaved] = useState<Saved<T> | null>(null);
  const latestServer = useRef(server);
  useLayoutEffect(() => {
    latestServer.current = server;
  }, [server]);
  const settled = saved !== null && !refreshing && !same(saved.base, server);
  if (settled) setSaved(null);
  const value = saved && !settled ? saved.value : server;

  function save(next: T) {
    const base = latestServer.current;
    setSaved((previous) => ({ base: previous?.base ?? base, value: next }));
    startRefresh(() => router.refresh());
  }

  return [value, save] as const;
}
