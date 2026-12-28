"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";

import type { SupabasePublicConfig } from "@/lib/supabase/config";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";

import { createRealtimeRecovery, isOnline, isVisible } from "./realtime-recovery";

export const VERIFIED_SNAPSHOT_RECHECK_MS = 30_000;

/** The snapshots shown while no verified value can be. */
type HiddenSnapshots<Snapshot> = Record<"loading" | "offline" | "unavailable" | "error", Snapshot>;

/**
 * A small value read from the database for a sidebar badge, shared by every workspace `(app)`
 * route. Realtime changes only signal; every read goes back to the database, so a missed event
 * is corrected by the next recheck, focus or reconnect. The realtime instance stays available
 * while the tab is hidden, so background tabs still reconcile their badge; only the periodic
 * recheck pauses.
 */
export function createVerifiedSnapshotSubscription<
  Value,
  Snapshot extends { status: string },
>(options: {
  topic: string;
  config: SupabasePublicConfig | null;
  hidden: HiddenSnapshots<Snapshot>;
  isSame: (left: Snapshot, right: Snapshot) => boolean;
  /** A failed read that means the viewer has no access: shown as unavailable, never retried. */
  isAccessError?: (error: unknown) => boolean;
  load: (signal: AbortSignal) => Promise<Value>;
  online?: () => boolean;
  /** Adds the Postgres changes that make the value stale. */
  watch: (channel: RealtimeChannel, invalidate: () => void) => RealtimeChannel;
  toSnapshot: (value: Value) => Snapshot;
}) {
  const { config, hidden, topic } = options;
  const online = options.online ?? isOnline;

  let snapshot = hidden.loading;
  let revision = 0;
  let lastVerifiedAt = 0;
  let scheduleRecheck = () => {};
  let cleanup: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const recovery = createRealtimeRecovery({ available: () => online() });

  function publish(next: Snapshot) {
    if (options.isSame(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  /** A value the server just answered; it supersedes any read in flight. */
  function publishVerified(value: Value) {
    revision++;
    lastVerifiedAt = Date.now();
    scheduleRecheck();
    publish(options.toSnapshot(value));
  }

  async function refresh(signal: AbortSignal) {
    const requestRevision = revision;
    const current = () => requestRevision === revision;
    if (!online()) {
      publish(hidden.offline);
      return;
    }
    if (snapshot.status !== "ready") publish(hidden.loading);
    // A read that recovery abandons (a hung request hits its deadline) can no
    // longer vouch for the value on screen, so hide it until a read succeeds.
    // A newer verified report supersedes this request and keeps its value.
    const hideUnverified = () => {
      if (current()) publish(online() ? hidden.loading : hidden.offline);
    };
    signal.addEventListener("abort", hideUnverified, { once: true });
    try {
      const value = await options.load(signal);
      if (!current() || signal.aborted || !online()) return;
      publishVerified(value);
    } catch (error) {
      if (!current() || signal.aborted) throw error;
      if (!online()) {
        publish(hidden.offline);
        return;
      }
      if (options.isAccessError?.(error)) {
        publish(hidden.unavailable);
        return;
      }
      publish(hidden.error);
      throw error;
    } finally {
      signal.removeEventListener("abort", hideUnverified);
    }
  }

  function connect() {
    if (!config) {
      publish(hidden.unavailable);
      return () => {};
    }

    const detachRecovery = recovery.attach();
    const unregister = recovery.register({
      key: topic,
      role: "page",
      required: true,
      refresh,
      subscribe: (onStatus, isCurrent) =>
        subscribeDeferredAuthenticatedChannel(
          () => loadSupabaseBrowserClient(config),
          (supabase) =>
            options.watch(supabase.channel(topic), () => {
              if (isCurrent()) recovery.invalidate();
            }),
          onStatus,
          isCurrent,
        ),
    });

    function offline() {
      publish(hidden.offline);
    }
    function recheck(due: boolean) {
      if (!isVisible()) return;
      if (!online()) offline();
      else if (due) recovery.invalidate();
    }
    const recheckOld = () => recheck(Date.now() - lastVerifiedAt >= VERIFIED_SNAPSHOT_RECHECK_MS);

    // Counted from the last verified value. Recovery itself reads again when the connection returns.
    let timer: number | undefined;
    scheduleRecheck = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        scheduleRecheck();
        recheck(true);
      }, VERIFIED_SNAPSHOT_RECHECK_MS);
    };
    scheduleRecheck();
    window.addEventListener("focus", recheckOld);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", recheckOld);
    if (!online()) offline();
    recovery.readFirst();

    return () => {
      window.clearTimeout(timer);
      scheduleRecheck = () => {};
      window.removeEventListener("focus", recheckOld);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", recheckOld);
      unregister();
      detachRecovery();
    };
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => hidden.loading,
    /** Ignored while offline, when nothing on screen is verified. */
    reportVerified(value: Value) {
      if (online()) publishVerified(value);
    },
    /** Reads again, once started. */
    refresh() {
      if (cleanup) recovery.invalidate();
    },
    start() {
      if (cleanup) return cleanup;
      const disconnect = connect();
      cleanup = () => {
        disconnect();
        cleanup = null;
      };
      return cleanup;
    },
  };
}
