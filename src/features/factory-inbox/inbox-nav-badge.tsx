"use client";

import { formatFaviconBadgeCount } from "./inbox-favicon";
import { useOptionalPendingInbox } from "./inbox-pending-context";

/**
 * Sidebar unread counter for Inbox. Rendered `aria-hidden` so the navigation
 * link's accessible name stays exactly "Inbox".
 */
export function InboxNavBadge() {
  const pending = useOptionalPendingInbox();
  if (!pending || pending.status !== "ready" || pending.total === null || pending.total <= 0) {
    return null;
  }
  return (
    <span
      aria-hidden="true"
      className="type-annotation ms-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-semibold tabular-nums text-primary-foreground"
      data-inbox-pending-badge=""
    >
      {formatFaviconBadgeCount(pending.total)}
    </span>
  );
}
