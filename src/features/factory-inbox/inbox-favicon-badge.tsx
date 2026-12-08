"use client";

import { useEffect, useRef } from "react";

import { formatFaviconBadgeCount } from "./inbox-favicon";
import type { InboxFaviconController } from "./inbox-favicon-controller";
import { usePendingInbox } from "./inbox-pending-context";

export function InboxFaviconBadge() {
  const { status, total } = usePendingInbox();
  const controller = useRef<InboxFaviconController | null>(null);
  const loading = useRef(false);
  const desired = useRef<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      desired.current = null;
      controller.current?.dispose();
    };
  }, []);

  useEffect(() => {
    if (status === "ready" && total !== null) {
      const label = formatFaviconBadgeCount(total);
      desired.current = label;
      if (controller.current) {
        void controller.current.show(label);
        return;
      }
      if (loading.current) return;
      loading.current = true;
      void import("./inbox-favicon-controller")
        .then(({ createInboxFaviconController }) => {
          loading.current = false;
          if (!mounted.current || desired.current === null) return;
          const current = (controller.current ??= createInboxFaviconController());
          void current.show(desired.current);
        })
        .catch(() => {
          loading.current = false;
        });
    } else {
      desired.current = null;
      controller.current?.clear();
    }
  }, [status, total]);

  return null;
}
