"use client";

import { createRealtimeRecovery } from "@/features/wallie/realtime-recovery";
import type { SupabasePublicConfig } from "@/lib/supabase/config";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";

import { botUnreadTotal, parseBotSummaryRows, type BotListEntry } from "./bot-management-contracts";
import { botMessageCountsAsUnread } from "./bot-unread";

export const BOT_UNREAD_RECHECK_MS = 30_000;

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

const INITIAL_SNAPSHOT: BotUnreadSnapshot = HIDDEN.loading;

export class BotUnreadFetchError extends Error {}

/** The rows `list_my_bots` returns; throws on anything it cannot read. */
export function parseBotUnreadRows(data: unknown): BotListEntry[] {
  const bots = parseBotSummaryRows(data);
  if (!bots) throw new BotUnreadFetchError("The unread counts were invalid.");
  return bots;
}

function defaultOnline() {
  return typeof navigator === "undefined" || navigator.onLine;
}

function defaultVisible() {
  return typeof document === "undefined" || document.visibilityState === "visible";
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
  if (error) throw new BotUnreadFetchError(error.message);
  return parseBotUnreadRows(data);
}

export type BotUnreadSubscriptionOptions = {
  workspaceId: string;
  /** For links and New bot in the sidebar's bot list. */
  workspaceSlug: string;
  memberId: string;
  config: SupabasePublicConfig | null;
  fetchUnread?: (signal: AbortSignal) => Promise<readonly BotListEntry[]>;
  online?: () => boolean;
  visible?: () => boolean;
  now?: () => number;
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
  dispose: () => void;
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
 * invalidate it (RLS delivers only the viewer's own); reads always go back to
 * the database, so a missed event is corrected by the next recheck, focus or
 * reconnect.
 */
export function createBotUnreadSubscription(
  options: BotUnreadSubscriptionOptions,
): BotUnreadSubscription {
  const { workspaceId, memberId, config } = options;
  const online = options.online ?? defaultOnline;
  const visible = options.visible ?? defaultVisible;
  const now = options.now ?? Date.now;
  const loadUnread =
    options.fetchUnread ??
    ((signal: AbortSignal) =>
      config ? fetchBotUnread(config, workspaceId, signal) : Promise.resolve([]));
  const topic = `bot-unread:${workspaceId}:${memberId}`;

  let snapshot: BotUnreadSnapshot = INITIAL_SNAPSHOT;
  let revision = 0;
  let lastVerifiedAt = 0;
  const listeners = new Set<() => void>();

  function publish(next: BotUnreadSnapshot) {
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function publishVerified(bots: readonly BotListEntry[]) {
    revision++;
    lastVerifiedAt = now();
    publish(bots.length ? { status: "ready", bots, unread: botUnreadTotal(bots) } : HIDDEN.none);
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
    const hideUnverified = () => {
      if (current()) publish(online() ? HIDDEN.loading : HIDDEN.offline);
    };
    signal.addEventListener("abort", hideUnverified, { once: true });
    try {
      const value = await loadUnread(signal);
      if (!current() || signal.aborted || !online()) return;
      publishVerified(value);
    } catch (error) {
      if (!current() || signal.aborted) throw error;
      publish(online() ? HIDDEN.error : HIDDEN.offline);
      if (online()) throw error;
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
          (supabase) =>
            supabase
              .channel(topic)
              .on(
                "postgres_changes",
                {
                  event: "INSERT",
                  schema: "public",
                  table: "bot_messages",
                  filter: `workspace_id=eq.${workspaceId}`,
                },
                (change: { new?: unknown }) => {
                  if (!isCurrent()) return;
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
                    recovery.invalidate();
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
                  if (!isCurrent()) return;
                  // Only a new turn or one that ended changes whether a bot is
                  // working; a running turn's lease renewals do not.
                  const status = (change.new as { status?: unknown } | undefined)?.status;
                  if (
                    change.eventType === "INSERT" ||
                    (status !== "queued" && status !== "running")
                  ) {
                    recovery.invalidate();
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
                () => {
                  if (isCurrent()) recovery.invalidate();
                },
              ),
          onStatus,
          isCurrent,
        );
      },
    });

    function offline() {
      publish(HIDDEN.offline);
    }
    // Another tab may have read the conversation; bots rows send no realtime events.
    function recheck() {
      if (!visible()) return;
      if (!online()) {
        offline();
        return;
      }
      if (now() - lastVerifiedAt >= BOT_UNREAD_RECHECK_MS) recovery.invalidate();
    }
    function onlineAgain() {
      if (online()) recovery.invalidate();
    }
    function visibilityChanged() {
      if (visible()) recheck();
    }

    const interval = window.setInterval(recheck, BOT_UNREAD_RECHECK_MS);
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
    workspaceId,
    workspaceSlug: options.workspaceSlug,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => INITIAL_SNAPSHOT,
    reportVerifiedUnread(value) {
      if (!online()) return;
      const known = snapshot.status === "ready" ? snapshot.bots : null;
      // A bot the list does not hold yet (just created): read the list again.
      if (!known?.some(({ id }) => id === value.botId)) {
        recovery.invalidate();
        return;
      }
      publishVerified(
        known.map((bot) => (bot.id === value.botId ? { ...bot, unread: value.unread } : bot)),
      );
    },
    refresh() {
      if (cleanup) recovery.invalidate();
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
