"use client";

import { useLinkStatus } from "next/link";

/**
 * Instant click feedback for a `<Link>` whose destination is not prefetched.
 * Always rendered (no layout shift); CSS fades it in after a short delay so
 * prefetched, near-instant navigations never flash it. Must be a descendant of
 * the `<Link>` it reports on, and the link needs `position: relative`.
 */
export function LinkPendingHint() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden="true"
      className="ui-link-pending-hint"
      data-pending={pending ? "" : undefined}
    />
  );
}
