"use client";

import { formatFaviconBadgeCount } from "@/features/factory-inbox/inbox-favicon";

import { useOptionalBotUnread } from "./bot-unread-context";

/**
 * Unread counter for the Wallie tab. `aria-hidden` like the Inbox badge, so the
 * navigation link's accessible name stays exactly "Wallie".
 */
export function BotNavBadge() {
  const unread = useOptionalBotUnread();
  if (!unread || unread.status !== "ready" || unread.unread <= 0) return null;
  return <BotUnreadCount count={unread.unread} />;
}

export function BotUnreadCount({ count }: { count: number }) {
  return (
    <span
      aria-hidden="true"
      className="type-annotation ms-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-semibold tabular-nums text-primary-foreground"
      data-bot-unread-badge=""
    >
      {formatFaviconBadgeCount(count)}
    </span>
  );
}
