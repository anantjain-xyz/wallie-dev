"use client";

import { useContext, useEffect, useState, type ComponentType } from "react";

import { SessionSidebarEnabledContext } from "./session-sidebar-context";
import { SessionSidebarSkeleton } from "./session-sidebar-skeleton";

/**
 * The workspace's unarchived sessions in the desktop sidebar. Only this
 * placeholder ships with the shell (styles: the `ui-session-*` classes in
 * globals.css); the list, its actions and their toasts load after the page.
 * Outside a workspace layout it renders nothing.
 */
export function SessionSidebarNav() {
  const enabled = useContext(SessionSidebarEnabledContext);
  const [List, setList] = useState<ComponentType>();
  useEffect(() => {
    if (!enabled) return;
    // If the list cannot load, the placeholder stays; Sessions still opens the ledger.
    import("./session-sidebar-list").then(
      (module) => setList(() => module.SessionSidebarList),
      () => {},
    );
  }, [enabled]);
  if (!enabled) return null;
  if (List) return <List />;
  return <SessionSidebarSkeleton />;
}
