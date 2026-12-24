"use client";

import { useEffect, useState, type ComponentType } from "react";

export type SessionSidebarWorkspace = { id: string; slug: string };
type Props = { workspace: SessionSidebarWorkspace };

/**
 * The workspace's unarchived sessions, under Sessions in the desktop sidebar.
 * Only this ships with the shell, and every byte counts toward each route's
 * ceiling: the placeholder is one element whose skeleton rows are drawn by
 * `.ui-session-skeleton` in globals.css. The list, its subscription, actions
 * and toasts load after the page; if they cannot, the placeholder stays.
 */
export function SessionSidebarNav(props: Props) {
  const [List, setList] = useState<ComponentType<Props>>();
  useEffect(() => {
    import("./session-sidebar-list").then(
      (module) => setList(() => module.SessionSidebarList),
      () => {},
    );
  }, []);
  return List ? <List {...props} /> : <div className="ui-session-skeleton" />;
}
