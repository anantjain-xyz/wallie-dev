"use client";

import { useEffect, useState, type ComponentType } from "react";

export type SessionSidebarScope = { workspaceId: string; workspaceSlug: string };

/**
 * The workspace's unarchived sessions in the desktop sidebar. Only this
 * placeholder ships with the shell, and it is kept tiny: its skeleton rows are
 * drawn by the `ui-session-*` classes in globals.css. The list, its live
 * subscription, actions and toasts load after the page.
 */
export function SessionSidebarNav(props: SessionSidebarScope) {
  const [List, setList] = useState<ComponentType<SessionSidebarScope>>();
  useEffect(() => {
    // If the list cannot load, the placeholder stays; Sessions still opens the ledger.
    import("./session-sidebar-list").then(
      (module) => setList(() => module.SessionSidebarList),
      () => {},
    );
  }, []);
  return List ? <List {...props} /> : <SessionSidebarSkeleton />;
}

/** Recents with three rows the size of real ones, so nothing moves when the list arrives. */
export function SessionSidebarSkeleton() {
  return (
    <div aria-busy="true" aria-label="Sessions" className="ui-session-nav" role="group">
      <div className="ui-session-nav-head">Recents</div>
      <div className="ui-session-skeleton" data-session-skeleton="" />
    </div>
  );
}
