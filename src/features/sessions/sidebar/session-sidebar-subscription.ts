"use client";

import { createRealtimeRecovery } from "@/features/wallie/realtime-recovery";
import type { SupabasePublicConfig } from "@/lib/supabase/config";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";

import {
  SIDEBAR_MAX_PAGE_SIZE,
  SIDEBAR_PAGE_SIZE,
  appendSidebarPage,
  applySidebarOverrides,
  parseSidebarSessionList,
  sameSidebarList,
  sidebarCursor,
  type SidebarOverride,
  type SidebarSessionList,
} from "./session-sidebar-order";

/**
 * The sidebar's sessions in one workspace. `list` is the last verified read
 * with the member's own pending changes applied; it is kept (with `status`
 * `error` or `offline`) when a re-read fails, and null before the first one.
 */
export type SessionSidebarSnapshot = {
  list: SidebarSessionList | null;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  /** Every session shows, so reads page through to the last one. */
  showAll: boolean;
  status: "loading" | "offline" | "unavailable" | "error" | "ready";
};

export type SidebarPageRequest = {
  cursor: { id: string; updatedAt: string } | null;
  limit: number;
  signal: AbortSignal;
};

export class SessionSidebarFetchError extends Error {}

const INITIAL_SNAPSHOT: SessionSidebarSnapshot = {
  list: null,
  loadingMore: false,
  loadMoreFailed: false,
  showAll: false,
  status: "loading",
};

/** `list_sidebar_sessions` through the browser client: RLS decides what the member sees. */
async function fetchSidebarSessions(
  config: SupabasePublicConfig,
  workspaceId: string,
  { cursor, limit, signal }: SidebarPageRequest,
): Promise<SidebarSessionList> {
  const supabase = await loadSupabaseBrowserClient(config);
  const { data, error } = await supabase
    .rpc("list_sidebar_sessions", {
      p_limit: limit,
      p_workspace_id: workspaceId,
      ...(cursor ? { p_cursor_id: cursor.id, p_cursor_updated_at: cursor.updatedAt } : {}),
    })
    .abortSignal(signal);
  if (error) throw new SessionSidebarFetchError(error.message);
  const list = parseSidebarSessionList(data);
  if (!list) throw new SessionSidebarFetchError("The sidebar sessions were invalid.");
  return list;
}

function defaultOnline() {
  return typeof navigator === "undefined" || navigator.onLine;
}

export type SessionSidebarSubscriptionOptions = {
  config: SupabasePublicConfig | null;
  fetchPage?: (request: SidebarPageRequest) => Promise<SidebarSessionList>;
  online?: () => boolean;
  workspaceId: string;
  workspaceSlug: string;
};

/** A pending change: confirm once the server agreed, revert if it refused. */
export type SidebarOverrideHandle = { confirm: () => void; revert: () => void };

export type SessionSidebarSubscription = {
  /** Shows `override` for the session at once, until a read after `confirm` or a `revert`. */
  applyOverride: (sessionId: string, override: SidebarOverride) => SidebarOverrideHandle;
  dispose: () => void;
  getServerSnapshot: () => SessionSidebarSnapshot;
  getSnapshot: () => SessionSidebarSnapshot;
  refresh: () => void;
  /** Shows every session, loading those not loaded yet (again after a failure), or the preview. */
  setShowAll: (showAll: boolean) => void;
  start: () => () => void;
  subscribe: (listener: () => void) => () => void;
  workspaceId: string;
  workspaceSlug: string;
};

type OverrideEntry = { confirmedAt?: number; override: SidebarOverride; token: number };

/**
 * One subscription per workspace `(app)` layout. Any change to the
 * workspace's sessions (created, renamed, archived, moved) invalidates the
 * list; the realtime recovery coalesces bursts into one re-read and re-reads
 * after reconnecting, going online or the tab becoming visible again. While
 * every session shows, a re-read replaces the list only once it has them all.
 */
export function createSessionSidebarSubscription(
  options: SessionSidebarSubscriptionOptions,
): SessionSidebarSubscription {
  const { config, workspaceId } = options;
  const online = options.online ?? defaultOnline;
  const loadPage =
    options.fetchPage ??
    ((request: SidebarPageRequest) =>
      config
        ? fetchSidebarSessions(config, workspaceId, request)
        : Promise.resolve({ hasMore: false, pinned: [], recent: [] }));
  const topic = `session-sidebar:${workspaceId}`;

  let snapshot = INITIAL_SNAPSHOT;
  let base: SidebarSessionList | null = null;
  let status: SessionSidebarSnapshot["status"] = "loading";
  let loadingMore = false;
  let loadMoreFailed = false;
  let showAll = false;
  let moreController: AbortController | null = null;
  /** Orders reads and confirmations: a read only drops overrides confirmed before it began. */
  let clock = 0;
  let appliedReadAt = 0;
  let nextToken = 0;
  const overrides = new Map<string, OverrideEntry>();
  const listeners = new Set<() => void>();
  const recovery = createRealtimeRecovery({ available: () => online() });

  function publish() {
    const view = new Map([...overrides].map(([id, entry]) => [id, entry.override]));
    const list = base ? applySidebarOverrides(base, view) : null;
    if (
      snapshot.status === status &&
      snapshot.loadingMore === loadingMore &&
      snapshot.loadMoreFailed === loadMoreFailed &&
      snapshot.showAll === showAll &&
      sameSidebarList(snapshot.list, list)
    ) {
      return;
    }
    snapshot = { list, loadingMore, loadMoreFailed, showAll, status };
    for (const listener of listeners) listener();
  }

  async function refresh(signal: AbortSignal) {
    const startedAt = ++clock;
    if (!online()) {
      status = "offline";
      publish();
      return;
    }
    if (!base) {
      status = "loading";
      publish();
    }
    const limit = showAll ? SIDEBAR_MAX_PAGE_SIZE : SIDEBAR_PAGE_SIZE;
    try {
      const list = await readRest(await loadPage({ cursor: null, limit, signal }), signal);
      // A read that began before the newest applied one answers older data.
      if (signal.aborted || startedAt < appliedReadAt) return;
      appliedReadAt = startedAt;
      base = list;
      stopLoadingMore();
      for (const [id, entry] of overrides) {
        if (entry.confirmedAt !== undefined && entry.confirmedAt < startedAt) overrides.delete(id);
      }
      status = "ready";
      loadMoreFailed = false;
      publish();
    } catch (error) {
      if (signal.aborted || startedAt < appliedReadAt) throw error;
      status = online() ? "error" : "offline";
      publish();
      if (online()) throw error;
    }
  }

  /** Reads what is left after `list`'s last recent, for as long as every session should show. */
  async function readRest(
    list: SidebarSessionList,
    signal: AbortSignal,
    onPage?: (list: SidebarSessionList) => void,
  ) {
    let cursor = sidebarCursor(list);
    while (showAll && list.hasMore && cursor) {
      const page = await loadPage({ cursor, limit: SIDEBAR_MAX_PAGE_SIZE, signal });
      if (signal.aborted) break;
      list = appendSidebarPage(list, page);
      onPage?.(list);
      const next = sidebarCursor(list);
      // A page that adds nothing would be asked for again forever.
      if (next?.id === cursor.id) break;
      cursor = next;
    }
    return list;
  }

  function stopLoadingMore() {
    moreController?.abort();
    moreController = null;
    loadingMore = false;
  }

  function loadRest() {
    if (!base?.hasMore || moreController) return;
    const controller = new AbortController();
    moreController = controller;
    loadingMore = true;
    void readRest(base, controller.signal, (list) => {
      base = list;
      publish();
    })
      .catch(() => {
        if (moreController === controller) loadMoreFailed = true;
      })
      .finally(() => {
        if (moreController !== controller) return;
        stopLoadingMore();
        publish();
      });
  }

  function start() {
    if (!config && !options.fetchPage) {
      status = "unavailable";
      publish();
      return () => {};
    }
    const detachRecovery = recovery.attach();
    const unregister = recovery.register({
      key: topic,
      role: "page",
      required: true,
      refresh,
      subscribe(onStatus, isCurrent) {
        if (!config) {
          queueMicrotask(() => {
            if (isCurrent()) onStatus("SUBSCRIBED");
          });
          return () => {};
        }
        return subscribeDeferredAuthenticatedChannel(
          () => loadSupabaseBrowserClient(config),
          (supabase) =>
            supabase.channel(topic).on(
              "postgres_changes",
              {
                event: "*",
                schema: "public",
                table: "sessions",
                filter: `workspace_id=eq.${workspaceId}`,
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
      status = "offline";
      publish();
    }
    window.addEventListener("offline", offline);
    if (!online()) offline();
    recovery.invalidate();
    return () => {
      window.removeEventListener("offline", offline);
      stopLoadingMore();
      unregister();
      detachRecovery();
    };
  }

  let cleanup: (() => void) | null = null;

  return {
    applyOverride(sessionId, override) {
      const token = ++nextToken;
      overrides.set(sessionId, { override, token });
      publish();
      const current = () => overrides.get(sessionId)?.token === token;
      return {
        confirm() {
          if (!current()) return;
          overrides.get(sessionId)!.confirmedAt = ++clock;
          if (cleanup) recovery.invalidate();
        },
        revert() {
          if (!current()) return;
          overrides.delete(sessionId);
          publish();
        },
      };
    },
    dispose() {
      cleanup?.();
    },
    getServerSnapshot: () => INITIAL_SNAPSHOT,
    getSnapshot: () => snapshot,
    refresh() {
      if (cleanup) recovery.invalidate();
    },
    setShowAll(next) {
      showAll = next;
      loadMoreFailed = false;
      if (showAll) loadRest();
      else stopLoadingMore();
      publish();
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
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    workspaceId,
    workspaceSlug: options.workspaceSlug,
  };
}
