"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

import type {
  SessionSidebarSnapshot,
  SessionSidebarSubscription,
} from "./session-sidebar-subscription";

/**
 * Null outside a workspace (fixtures, tests, pages without the layout): the
 * sidebar then shows no session list at all.
 */
export const SessionSidebarContext = createContext<SessionSidebarSubscription | null>(null);

/**
 * True inside the workspace layout, before the subscription has loaded too:
 * the placeholder holds the list's place from the first paint.
 */
export const SessionSidebarEnabledContext = createContext(false);

const LOADING = {
  list: null,
  loadingMore: false,
  loadMoreFailed: false,
  status: "loading",
} as const satisfies SessionSidebarSnapshot;
const subscribeNothing = () => () => {};
const getLoading = () => LOADING;

export function SessionSidebarProvider({
  children,
  workspaceId,
  workspaceSlug,
}: {
  children: ReactNode;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const config = useSupabasePublicConfig();
  const [subscription, setSubscription] = useState<SessionSidebarSubscription | null>(null);
  // Loaded after the page, like the bot list: first paint never waits for it.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void import("./session-sidebar-subscription").then(({ createSessionSidebarSubscription }) => {
      if (cancelled) return;
      const next = createSessionSidebarSubscription({ config, workspaceId, workspaceSlug });
      stop = next.start();
      setSubscription(next);
    });
    return () => {
      cancelled = true;
      stop?.();
      setSubscription(null);
    };
  }, [config, workspaceId, workspaceSlug]);
  return (
    <SessionSidebarEnabledContext.Provider value>
      <SessionSidebarContext.Provider value={subscription}>
        {children}
      </SessionSidebarContext.Provider>
    </SessionSidebarEnabledContext.Provider>
  );
}

export type SessionSidebarState = SessionSidebarSnapshot &
  Pick<
    SessionSidebarSubscription,
    "applyOverride" | "loadMore" | "refresh" | "workspaceId" | "workspaceSlug"
  >;

/** The sidebar session list's state, or null until (or without) a subscription. */
export function useOptionalSessionSidebar(): SessionSidebarState | null {
  const subscription = useContext(SessionSidebarContext);
  const snapshot = useSyncExternalStore(
    subscription?.subscribe ?? subscribeNothing,
    subscription?.getSnapshot ?? getLoading,
    subscription?.getServerSnapshot ?? getLoading,
  );
  if (!subscription) return null;
  return { ...subscription, ...snapshot };
}
