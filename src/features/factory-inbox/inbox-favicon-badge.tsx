"use client";

import { useEffect, useRef } from "react";

import { formatFaviconBadgeCount } from "./inbox-favicon";
import {
  createInboxFaviconController,
  type InboxFaviconController,
} from "./inbox-favicon-controller";
import { usePendingInbox } from "./inbox-pending-context";
import {
  createInboxTitleController,
  formatInboxTitleCount,
  type InboxTitleController,
} from "./inbox-title-controller";

export function InboxFaviconBadge() {
  const { status, total } = usePendingInbox();
  const faviconController = useRef<InboxFaviconController | null>(null);
  const titleController = useRef<InboxTitleController | null>(null);

  useEffect(() => {
    const favicon = (faviconController.current ??= createInboxFaviconController());
    const title = (titleController.current ??= createInboxTitleController());
    if (status === "ready" && total !== null) {
      void favicon.show(formatFaviconBadgeCount(total));
      const titleCount = formatInboxTitleCount(total);
      if (titleCount) {
        title.show(titleCount);
      } else {
        title.clear();
      }
    } else {
      favicon.clear();
      title.clear();
    }
  }, [status, total]);

  useEffect(
    () => () => {
      faviconController.current?.dispose();
      titleController.current?.dispose();
    },
    [],
  );

  return null;
}
