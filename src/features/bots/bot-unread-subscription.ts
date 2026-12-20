"use client";

import { createRealtimeRecovery } from "@/features/wallie/realtime-recovery";
import type { SupabasePublicConfig } from "@/lib/supabase/config";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";

import { botMessageCountsAsUnread } from "./bot-unread";

export const BOT_UNREAD_RECHECK_MS = 30_000;

export type BotUnread = { botId: string; unread: number };

/**
 * The viewer's unread count for their default bot in one workspace. `none`
 * means they have no bot there (yet); the badge shows only for `ready`.
 */
export type BotUnreadSnapshot =
  | { status: "loading" | "offline" | "unavailable" | "error" | "none"; botId: null; unread: null }
  | { status: "ready"; botId: string; unread: number };

const HIDDEN = {
  loading: { status: "loading", botId: null, unread: null },
  offline: { status: "offline", botId: null, unread: null },
  unavailable: { status: "unavailable", botId: null, unread: null },
  error: { status: "error", botId: null, unread: null },
  none: { status: "none", botId: null, unread: null },
} as const satisfies Record<string, BotUnreadSnapshot>;

const INITIAL_SNAPSHOT: BotUnreadSnapshot = HIDDEN.loading;

export class BotUnreadFetchError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The one row `my_bot_unread` returns, or null for none; throws on anything else. */
export function parseBotUnreadRows(data: unknown): BotUnread | null {
  if (data === null || (Array.isArray(data) && data.length === 0)) return null;
  const row: unknown = Array.isArray(data) && data.length === 1 ? data[0] : undefined;
  const { bot_id: botId, unread } = (row ?? {}) as { bot_id?: unknown; unread?: unknown };
  if (typeof botId !== "string" || !UUID.test(botId) || !Number.isSafeInteger(unread)) {
    throw new BotUnreadFetchError("The unread count was invalid.");
  }
  if ((unread as number) < 0) throw new BotUnreadFetchError("The unread count was invalid.");
  return { botId, unread: unread as number };
}

function defaultOnline() {
  return typeof navigator === "undefined" || navigator.onLine;
}

function defaultVisible() {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/** `my_bot_unread` through RLS: the caller's own default bot, nobody else's. */
async function fetchBotUnread(
  config: SupabasePublicConfig,
  workspaceId: string,
  signal: AbortSignal,
): Promise<BotUnread | null> {
  const supabase = await loadSupabaseBrowserClient(config);
  const { data, error } = await supabase
    .rpc("my_bot_unread", { p_workspace_id: workspaceId })
    .abortSignal(signal);
  if (error) throw new BotUnreadFetchError(error.message);
  return parseBotUnreadRows(data);
}

export type BotUnreadSubscriptionOptions = {
  workspaceId: string;
  memberId: string;
  config: SupabasePublicConfig | null;
  fetchUnread?: (signal: AbortSignal) => Promise<BotUnread | null>;
  online?: () => boolean;
  visible?: () => boolean;
  now?: () => number;
};

export type BotUnreadSubscription = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => BotUnreadSnapshot;
  getServerSnapshot: () => BotUnreadSnapshot;
  /** A count the server just returned (after marking read); newer than any read in flight. */
  reportVerifiedUnread: (value: BotUnread) => void;
  start: () => () => void;
  dispose: () => void;
};

function sameSnapshot(left: BotUnreadSnapshot, right: BotUnreadSnapshot) {
  return left.status === right.status && left.botId === right.botId && left.unread === right.unread;
}

/**
 * Workspace-scoped unread count for the Wallie tab, shared by every workspace
 * `(app)` route. Bot message inserts that count as unread (RLS delivers only
 * the viewer's own) invalidate it; reads always go back to the database, so a
 * missed event is corrected by the next recheck, focus or reconnect.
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
      config ? fetchBotUnread(config, workspaceId, signal) : Promise.resolve(null));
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

  function publishVerified(value: BotUnread | null) {
    revision++;
    lastVerifiedAt = now();
    publish(value ? { status: "ready", botId: value.botId, unread: value.unread } : HIDDEN.none);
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
                  if (
                    botMessageCountsAsUnread({
                      author: String(row.author ?? ""),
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
      // Only the bot the badge counts; another bot's marker says nothing about it.
      if (snapshot.status === "ready" && snapshot.botId !== value.botId) return;
      publishVerified(value);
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
