"use client";

import type { SupabasePublicConfig } from "@/lib/supabase/config";
import { loadSupabaseBrowserClient } from "@/lib/supabase/deferred-browser";
import { factoryInboxCountsRpcSchema } from "@/lib/factories/inbox-schema";
import { createVerifiedSnapshotSubscription } from "@/features/wallie/verified-snapshot-subscription";

export type PendingInboxCounts = { review: number; clarification: number };

export type PendingInboxSnapshot =
  | {
      status: "loading" | "offline" | "unavailable" | "error";
      counts: null;
      total: null;
    }
  | { status: "ready"; counts: PendingInboxCounts; total: number };

export const HIDDEN_INBOX_SNAPSHOTS = {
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
};

export type PendingInboxSubscription = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PendingInboxSnapshot;
  getServerSnapshot: () => PendingInboxSnapshot;
  reportVerifiedCounts: (counts: PendingInboxCounts) => void;
  start: () => () => void;
};

function sameSnapshot(left: PendingInboxSnapshot, right: PendingInboxSnapshot) {
  return (
    left.status === right.status &&
    left.total === right.total &&
    left.counts?.review === right.counts?.review &&
    left.counts?.clarification === right.counts?.clarification
  );
}

/** Workspace-scoped pending Inbox counts shared by every workspace `(app)` route. */
export function createPendingInboxSubscription(
  options: PendingInboxSubscriptionOptions,
): PendingInboxSubscription {
  const { workspaceId, memberId, config } = options;
  const { getServerSnapshot, getSnapshot, reportVerified, start, subscribe } =
    createVerifiedSnapshotSubscription<PendingInboxCounts, PendingInboxSnapshot>({
      topic: `inbox-pending:${workspaceId}:${memberId}`,
      config,
      hidden: HIDDEN_INBOX_SNAPSHOTS,
      isSame: sameSnapshot,
      isAccessError: (error) =>
        error instanceof PendingInboxFetchError && [401, 403, 404].includes(error.status),
      load:
        options.fetchCounts ?? ((signal) => fetchPendingInboxCounts(config, workspaceId, signal)),
      online: options.online,
      toSnapshot: ({ clarification, review }) => ({
        status: "ready",
        counts: { clarification, review },
        total: review + clarification,
      }),
      watch: (channel, invalidate) =>
        channel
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
          ),
    });

  return { getServerSnapshot, getSnapshot, reportVerifiedCounts: reportVerified, start, subscribe };
}
