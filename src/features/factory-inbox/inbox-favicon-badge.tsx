"use client";

import { useEffect, useRef } from "react";

import { formatFaviconBadgeCount } from "./inbox-favicon";
import {
  createInboxFaviconController,
  type InboxFaviconController,
} from "./inbox-favicon-controller";
import { usePendingInbox } from "./inbox-pending-context";

export function InboxFaviconBadge() {
  const { status, total } = usePendingInbox();
  const controller = useRef<InboxFaviconController | null>(null);

  useEffect(() => {
    const current = (controller.current ??= createInboxFaviconController());
    if (status === "ready" && total !== null) {
      void current.show(formatFaviconBadgeCount(total));
    } else {
      current.clear();
    }
  }, [status, total]);

  useEffect(() => () => controller.current?.dispose(), []);

  return null;
}
