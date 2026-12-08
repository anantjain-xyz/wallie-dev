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
  createPendingInboxSubscription,
  type PendingInboxSnapshot,
  type PendingInboxSubscription,
} from "./pending-inbox-subscription";

const PendingInboxContext = createContext<PendingInboxSubscription | null>(null);
const noSubscriptionSnapshot = {
  status: "loading",
  counts: null,
  total: null,
} as const satisfies PendingInboxSnapshot;
const subscribeNothing = () => () => {};
const getNoSubscriptionSnapshot = () => noSubscriptionSnapshot;

export function InboxPendingProvider({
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
    () => createPendingInboxSubscription({ config, memberId, workspaceId }),
    [config, memberId, workspaceId],
  );
  useEffect(() => subscription.start(), [subscription]);
  return (
    <PendingInboxContext.Provider value={subscription}>{children}</PendingInboxContext.Provider>
  );
}

export type PendingInboxState = PendingInboxSnapshot & {
  reportVerifiedCounts: PendingInboxSubscription["reportVerifiedCounts"];
};

export function usePendingInbox(): PendingInboxState {
  const subscription = useContext(PendingInboxContext);
  const state = usePendingInboxSubscription(subscription);
  if (!state) {
    throw new Error("usePendingInbox must be used inside InboxPendingProvider.");
  }
  return state;
}

export function useOptionalPendingInbox(): PendingInboxState | null {
  return usePendingInboxSubscription(useContext(PendingInboxContext));
}

function usePendingInboxSubscription(
  subscription: PendingInboxSubscription | null,
): PendingInboxState | null {
  const snapshot = useSyncExternalStore(
    subscription?.subscribe ?? subscribeNothing,
    subscription?.getSnapshot ?? getNoSubscriptionSnapshot,
    subscription?.getServerSnapshot ?? getNoSubscriptionSnapshot,
  );
  if (!subscription) return null;
  return { ...snapshot, reportVerifiedCounts: subscription.reportVerifiedCounts };
}
