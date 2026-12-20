"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

import {
  createBotUnreadSubscription,
  type BotUnreadSnapshot,
  type BotUnreadSubscription,
} from "./bot-unread-subscription";

const BotUnreadContext = createContext<BotUnreadSubscription | null>(null);
const noSubscriptionSnapshot = {
  status: "loading",
  botId: null,
  unread: null,
} as const satisfies BotUnreadSnapshot;
const subscribeNothing = () => () => {};
const getNoSubscriptionSnapshot = () => noSubscriptionSnapshot;

export function BotUnreadProvider({
  children,
  memberId,
  workspaceId,
}: {
  children: ReactNode;
  memberId: string;
  workspaceId: string;
}) {
  const config = useSupabasePublicConfig();
  const subscription = useMemo(
    () => createBotUnreadSubscription({ config, memberId, workspaceId }),
    [config, memberId, workspaceId],
  );
  useEffect(() => subscription.start(), [subscription]);
  return <BotUnreadContext.Provider value={subscription}>{children}</BotUnreadContext.Provider>;
}

export type BotUnreadState = BotUnreadSnapshot & {
  reportVerifiedUnread: BotUnreadSubscription["reportVerifiedUnread"];
};

/** The badge's state, or null outside a workspace (fixtures, tests). */
export function useOptionalBotUnread(): BotUnreadState | null {
  const subscription = useContext(BotUnreadContext);
  const snapshot = useSyncExternalStore(
    subscription?.subscribe ?? subscribeNothing,
    subscription?.getSnapshot ?? getNoSubscriptionSnapshot,
    subscription?.getServerSnapshot ?? getNoSubscriptionSnapshot,
  );
  if (!subscription) return null;
  return { ...snapshot, reportVerifiedUnread: subscription.reportVerifiedUnread };
}
