"use client";

import { createVerifiedSnapshotSubscription } from "@/features/wallie/verified-snapshot-subscription";
import type { SupabasePublicConfig } from "@/lib/supabase/config";
import { loadSupabaseBrowserClient } from "@/lib/supabase/deferred-browser";

import { botUnreadTotal, parseBotSummaryRows, type BotListEntry } from "./bot-management-contracts";
import { botMessageCountsAsUnread } from "./bot-unread";

/** One bot's count, as the read route answers it after marking that bot read. */
export type BotUnread = { botId: string; unread: number };

/**
 * The viewer's bots in one workspace with their unread counts, and the badge's
 * total: unread across active bots. `none` means they have no bot there (yet);
 * the badge shows only for `ready`.
 */
export type BotUnreadSnapshot =
  | {
      status: "loading" | "offline" | "unavailable" | "error" | "none";
      bots: null;
      unread: null;
    }
  | { status: "ready"; bots: readonly BotListEntry[]; unread: number };

const HIDDEN = {
  loading: { status: "loading", bots: null, unread: null },
  offline: { status: "offline", bots: null, unread: null },
  unavailable: { status: "unavailable", bots: null, unread: null },
  error: { status: "error", bots: null, unread: null },
  none: { status: "none", bots: null, unread: null },
} as const satisfies Record<string, BotUnreadSnapshot>;

/** The rows `list_my_bots` returns; throws on anything it cannot read. */
export function parseBotUnreadRows(data: unknown): BotListEntry[] {
  const bots = parseBotSummaryRows(data);
  if (!bots) throw new Error("The unread counts were invalid.");
  return bots;
}

/** `list_my_bots` through the browser client: the caller's own bots, nobody else's. */
async function fetchBotUnread(
  config: SupabasePublicConfig,
  workspaceId: string,
  signal: AbortSignal,
): Promise<BotListEntry[]> {
  const supabase = await loadSupabaseBrowserClient(config);
  const { data, error } = await supabase
    .rpc("list_my_bots", { p_workspace_id: workspaceId })
    .abortSignal(signal);
  if (error) throw new Error(error.message);
  return parseBotUnreadRows(data);
}

export type BotUnreadSubscriptionOptions = {
  workspaceId: string;
  /** For links and New bot in the sidebar's bot list. */
  workspaceSlug: string;
  memberId: string;
  config: SupabasePublicConfig | null;
  fetchUnread?: (signal: AbortSignal) => Promise<readonly BotListEntry[]>;
};

export type BotUnreadSubscription = {
  workspaceId: string;
  workspaceSlug: string;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => BotUnreadSnapshot;
  getServerSnapshot: () => BotUnreadSnapshot;
  /** A count the server just returned (after marking read); newer than any read in flight. */
  reportVerifiedUnread: (value: BotUnread) => void;
  /** Reads the list again: after creating, renaming, archiving or unarchiving a bot. */
  refresh: () => void;
  start: () => () => void;
};

function sameBots(left: readonly BotListEntry[] | null, right: readonly BotListEntry[] | null) {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((bot, index) => {
    const other = right[index]!;
    return (
      bot.id === other.id &&
      bot.name === other.name &&
      bot.isDefault === other.isDefault &&
      bot.status === other.status &&
      bot.unread === other.unread &&
      bot.lastActivityAt === other.lastActivityAt &&
      bot.job === other.job &&
      bot.look === other.look &&
      bot.color === other.color &&
      bot.preview?.text === other.preview?.text &&
      bot.preview?.author === other.preview?.author &&
      bot.hasActiveTurn === other.hasActiveTurn
    );
  });
}

function sameSnapshot(left: BotUnreadSnapshot, right: BotUnreadSnapshot) {
  return (
    left.status === right.status && left.unread === right.unread && sameBots(left.bots, right.bots)
  );
}

/**
 * Workspace-scoped bot list and unread counts for the sidebar's bot list,
 * shared by every workspace `(app)` route. Bot message inserts that count as
 * unread or that the member wrote (they change the preview), a turn that is
 * queued or ends (the working pulse) and a change to the member's row
 * invalidate it (RLS delivers only the viewer's own). Another tab may read a
 * conversation, and `bots` rows send no realtime events: the periodic recheck
 * corrects both.
 */
export function createBotUnreadSubscription(
  options: BotUnreadSubscriptionOptions,
): BotUnreadSubscription {
  const { workspaceId, workspaceSlug, memberId, config } = options;
  const { getServerSnapshot, getSnapshot, refresh, reportVerified, start, subscribe } =
    createVerifiedSnapshotSubscription<readonly BotListEntry[], BotUnreadSnapshot>({
      topic: `bot-unread:${workspaceId}:${memberId}`,
      config,
      hidden: HIDDEN,
      isSame: sameSnapshot,
      load:
        options.fetchUnread ??
        ((signal) => (config ? fetchBotUnread(config, workspaceId, signal) : Promise.resolve([]))),
      toSnapshot: (bots) =>
        bots.length ? { status: "ready", bots, unread: botUnreadTotal(bots) } : HIDDEN.none,
      watch: (channel, invalidate) =>
        channel
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "bot_messages",
              filter: `workspace_id=eq.${workspaceId}`,
            },
            (change: { new?: unknown }) => {
              const row = (change.new ?? {}) as {
                author?: unknown;
                kind?: unknown;
                payload?: unknown;
              };
              const author = String(row.author ?? "");
              if (
                author === "user" ||
                botMessageCountsAsUnread({
                  author,
                  kind: String(row.kind ?? ""),
                  payload: row.payload,
                })
              ) {
                invalidate();
              }
            },
          )
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "bot_turns",
              filter: `workspace_id=eq.${workspaceId}`,
            },
            (change: { eventType?: string; new?: unknown }) => {
              // Only a new turn or one that ended changes whether a bot is
              // working; a running turn's lease renewals do not.
              const status = (change.new as { status?: unknown } | undefined)?.status;
              if (change.eventType === "INSERT" || (status !== "queued" && status !== "running")) {
                invalidate();
              }
            },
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

  return {
    workspaceId,
    workspaceSlug,
    getServerSnapshot,
    getSnapshot,
    refresh,
    reportVerifiedUnread(value) {
      const known = getSnapshot().bots;
      // A bot the list does not hold yet (just created): read the list again.
      if (!known?.some(({ id }) => id === value.botId)) {
        refresh();
        return;
      }
      reportVerified(
        known.map((bot) => (bot.id === value.botId ? { ...bot, unread: value.unread } : bot)),
      );
    },
    start,
    subscribe,
  };
}
