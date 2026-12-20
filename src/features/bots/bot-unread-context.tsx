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

import type { BotUnreadSnapshot, BotUnreadSubscription } from "./bot-unread-subscription";

export const BotUnreadContext = createContext<BotUnreadSubscription | null>(null);
const noSubscriptionSnapshot = {
  status: "loading",
  bots: null,
  unread: null,
} as const satisfies BotUnreadSnapshot;
const subscribeNothing = () => () => {};
const getNoSubscriptionSnapshot = () => noSubscriptionSnapshot;

export function BotUnreadProvider({
  children,
  memberId,
  workspaceId,
  workspaceSlug,
}: {
  children: ReactNode;
  memberId: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const config = useSupabasePublicConfig();
  const [subscription, setSubscription] = useState<BotUnreadSubscription | null>(null);
  // Loaded after the page: every workspace route renders this provider, and the
  // badge is never needed for first paint.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void import("./bot-unread-subscription").then(({ createBotUnreadSubscription }) => {
      if (cancelled) return;
      const next = createBotUnreadSubscription({ config, memberId, workspaceId, workspaceSlug });
      stop = next.start();
      setSubscription(next);
    });
    return () => {
      cancelled = true;
      stop?.();
      setSubscription(null);
    };
  }, [config, memberId, workspaceId, workspaceSlug]);
  return <BotUnreadContext.Provider value={subscription}>{children}</BotUnreadContext.Provider>;
}

export type BotUnreadState = BotUnreadSnapshot &
  Pick<BotUnreadSubscription, "reportVerifiedUnread" | "refresh" | "workspaceId" | "workspaceSlug">;

/** The sidebar bot list's state, or null outside a workspace (fixtures, tests). */
export function useOptionalBotUnread(): BotUnreadState | null {
  const subscription = useContext(BotUnreadContext);
  const snapshot = useSyncExternalStore(
    subscription?.subscribe ?? subscribeNothing,
    subscription?.getSnapshot ?? getNoSubscriptionSnapshot,
    subscription?.getServerSnapshot ?? getNoSubscriptionSnapshot,
  );
  if (!subscription) return null;
  // The subscription's methods are closures, so spreading them is safe.
  return { ...subscription, ...snapshot };
}
