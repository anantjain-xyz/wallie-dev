"use client";

import type { SupabasePublicConfig } from "@/lib/supabase/config";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { factoryInboxCountsRpcSchema } from "@/lib/factories/inbox-schema";
import { createRealtimeRecovery } from "@/features/wallie/realtime-recovery";

export const PENDING_INBOX_ACCESS_RECHECK_MS = 30_000;

export type PendingInboxCounts = { review: number; clarification: number };

export type PendingInboxSnapshot =
  | {
      status: "loading" | "offline" | "unavailable" | "error";
      counts: null;
      total: null;
    }
  | { status: "ready"; counts: PendingInboxCounts; total: number };

const INITIAL_SNAPSHOT: PendingInboxSnapshot = {
  status: "loading",
  counts: null,
  total: null,
};
const HIDDEN = {
  loading: { status: "loading", counts: null, total: null },
  offline: { status: "offline", counts: null, total: null },
  unavailable: { status: "unavailable", counts: null, total: null },
  error: { status: "error", counts: null, total: null },
} as const satisfies Record<string, PendingInboxSnapshot>;

export class PendingInboxFetchError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Inbox counts request failed with ${status}.`);
    this.status = status;
  }
}

function defaultOnline() {
  return typeof navigator === "undefined" || navigator.onLine;
}

function defaultVisible() {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * `get_factory_inbox_counts` through the browser client. The function itself
 * requires an active human member of a workspace that is not being deleted and
 * returns null to anyone else.
 */
async function fetchPendingInboxCounts(
  config: SupabasePublicConfig | null,
  workspaceId: string,
  signal: AbortSignal,
): Promise<PendingInboxCounts> {
  const supabase = await loadSupabaseBrowserClient(config);
  const { data, error, status } = await supabase
    .rpc("get_factory_inbox_counts", { p_workspace_id: workspaceId })
    .abortSignal(signal);
  if (error) throw new PendingInboxFetchError(status);
  if (data === null) throw new PendingInboxFetchError(404);
  return factoryInboxCountsRpcSchema.parse(data);
}

export type PendingInboxSubscriptionOptions = {
  workspaceId: string;
  memberId: string;
  config: SupabasePublicConfig | null;
  fetchCounts?: (signal: AbortSignal) => Promise<PendingInboxCounts>;
  online?: () => boolean;
  visible?: () => boolean;
  now?: () => number;
};

export type PendingInboxSubscription = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PendingInboxSnapshot;
  getServerSnapshot: () => PendingInboxSnapshot;
  reportVerifiedCounts: (counts: PendingInboxCounts) => void;
  start: () => () => void;
  dispose: () => void;
};

function sameSnapshot(left: PendingInboxSnapshot, right: PendingInboxSnapshot) {
  return (
    left.status === right.status &&
    left.total === right.total &&
    left.counts?.review === right.counts?.review &&
    left.counts?.clarification === right.counts?.clarification
  );
}

/**
 * Workspace-scoped pending Inbox counts shared by every workspace `(app)` route.
 * The realtime instance stays available while the tab is hidden so background
 * tabs still reconcile their badge; only the periodic access recheck pauses.
 */
export function createPendingInboxSubscription(
  options: PendingInboxSubscriptionOptions,
): PendingInboxSubscription {
  const { workspaceId, memberId, config } = options;
  const online = options.online ?? defaultOnline;
  const visible = options.visible ?? defaultVisible;
  const now = options.now ?? Date.now;
  const loadCounts =
    options.fetchCounts ??
    ((signal: AbortSignal) => fetchPendingInboxCounts(config, workspaceId, signal));
  const topic = `inbox-pending:${workspaceId}:${memberId}`;

  let snapshot: PendingInboxSnapshot = INITIAL_SNAPSHOT;
  let revision = 0;
  let lastVerifiedAt = 0;
  const listeners = new Set<() => void>();

  function publish(next: PendingInboxSnapshot) {
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function publishReady(counts: PendingInboxCounts) {
    revision++;
    lastVerifiedAt = now();
    publish({
      status: "ready",
      counts: { clarification: counts.clarification, review: counts.review },
      total: counts.review + counts.clarification,
    });
  }

  const recovery = createRealtimeRecovery({ available: () => online() });

  async function refresh(signal: AbortSignal) {
    const requestRevision = revision;
    const current = () => requestRevision === revision;
    if (!online()) {
      publish(HIDDEN.offline);
      return;
    }
    if (snapshot.status !== "ready") publish(HIDDEN.loading);
    // A read that recovery abandons (a hung request hits its deadline) can no
    // longer vouch for the count on screen, so hide it until a read succeeds.
    // A newer verified report supersedes this request and keeps its count.
    const hideUnverified = () => {
      if (current()) publish(online() ? HIDDEN.loading : HIDDEN.offline);
    };
    signal.addEventListener("abort", hideUnverified, { once: true });
    try {
      const counts = await loadCounts(signal);
      if (!current() || signal.aborted || !online()) return;
      publishReady(counts);
    } catch (error) {
      if (!current() || signal.aborted) throw error;
      if (!online()) {
        publish(HIDDEN.offline);
        return;
      }
      if (error instanceof PendingInboxFetchError && [401, 403, 404].includes(error.status)) {
        publish(HIDDEN.unavailable);
        return;
      }
      publish(HIDDEN.error);
      throw error;
    } finally {
      signal.removeEventListener("abort", hideUnverified);
    }
  }

  function start() {
    if (!config) {
      publish(HIDDEN.unavailable);
      return () => {};
    }

    const detachRecovery = recovery.attach();
    const unregister = recovery.register({
      key: topic,
      role: "page",
      required: true,
      refresh,
      subscribe(onStatus, isCurrent) {
        return subscribeDeferredAuthenticatedChannel(
          () => loadSupabaseBrowserClient(config),
          (supabase) => {
            function invalidate() {
              if (isCurrent()) recovery.invalidate();
            }
            return supabase
              .channel(topic)
              .on(
                "postgres_changes",
                {
                  event: "INSERT",
                  schema: "public",
                  table: "sessions",
                  filter: `workspace_id=eq.${workspaceId}`,
                },
                invalidate,
              )
              .on(
                "postgres_changes",
                {
                  event: "UPDATE",
                  schema: "public",
                  table: "sessions",
                  filter: `workspace_id=eq.${workspaceId}`,
                },
                invalidate,
              )
              .on(
                "postgres_changes",
                {
                  event: "UPDATE",
                  schema: "public",
                  table: "workspace_members",
                  filter: `id=eq.${memberId}`,
                },
                invalidate,
              );
          },
          onStatus,
          isCurrent,
        );
      },
    });

    function offline() {
      publish(HIDDEN.offline);
    }
    function recheck() {
      if (!visible()) return;
      if (!online()) {
        offline();
        return;
      }
      if (now() - lastVerifiedAt >= PENDING_INBOX_ACCESS_RECHECK_MS) recovery.invalidate();
    }
    function onlineAgain() {
      if (online()) recovery.invalidate();
    }
    function visibilityChanged() {
      if (visible()) recheck();
    }

    const interval = window.setInterval(recheck, PENDING_INBOX_ACCESS_RECHECK_MS);
    window.addEventListener("focus", recheck);
    window.addEventListener("online", onlineAgain);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visibilityChanged);
    if (!online()) offline();
    recovery.invalidate();

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", recheck);
      window.removeEventListener("online", onlineAgain);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visibilityChanged);
      unregister();
      detachRecovery();
    };
  }

  let cleanup: (() => void) | null = null;

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => INITIAL_SNAPSHOT,
    reportVerifiedCounts(counts) {
      if (!online()) return;
      publishReady(counts);
    },
    start() {
      if (cleanup) return cleanup;
      const inner = start();
      cleanup = () => {
        inner();
        cleanup = null;
      };
      return cleanup;
    },
    dispose() {
      cleanup?.();
    },
  };
}
