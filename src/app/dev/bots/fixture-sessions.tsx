"use client";

import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";

import {
  SessionSidebarContext,
  SessionSidebarEnabledContext,
} from "@/features/sessions/sidebar/session-sidebar-context";
import { SessionSidebarView } from "@/features/sessions/sidebar/session-sidebar-list";
import type { SidebarSessionList } from "@/features/sessions/sidebar/session-sidebar-order";
import type {
  SessionSidebarSnapshot,
  SessionSidebarSubscription,
} from "@/features/sessions/sidebar/session-sidebar-subscription";

import { FIXTURE_SIDEBAR_SESSIONS } from "./fixture-session-list";

/** A stand-in for the browser subscription that always answers `list`. */
function fixtureSubscription(list: SidebarSessionList): SessionSidebarSubscription {
  const snapshot: SessionSidebarSnapshot = {
    list,
    loadingMore: false,
    loadMoreFailed: false,
    status: "ready",
  };
  const handle = { confirm: () => {}, revert: () => {} };
  return {
    applyOverride: () => handle,
    dispose: () => {},
    getServerSnapshot: () => snapshot,
    getSnapshot: () => snapshot,
    loadMore: () => {},
    refresh: () => {},
    start: () => () => {},
    subscribe: () => () => {},
    workspaceId: "00000000-0000-4000-8000-00000000f1a7",
    workspaceSlug: "acme",
  };
}

export function FixtureSessionsProvider({
  children,
  list = FIXTURE_SIDEBAR_SESSIONS,
}: {
  children: ReactNode;
  list?: SidebarSessionList;
}) {
  const [subscription] = useState(() => fixtureSubscription(list));
  return (
    <SessionSidebarEnabledContext.Provider value>
      <SessionSidebarContext.Provider value={subscription}>
        {children}
      </SessionSidebarContext.Provider>
    </SessionSidebarEnabledContext.Provider>
  );
}

/** One state of the session list on its own, at the sidebar's width. */
export function FixtureSessionNavState({
  collapsed = false,
  forceActions = false,
  list,
  verified = true,
}: {
  collapsed?: boolean;
  /** Shows the first recent's actions as hover would (the capture cannot hover). */
  forceActions?: boolean;
  list: SidebarSessionList | null;
  verified?: boolean;
}) {
  const pathname = usePathname() ?? "";
  const [isCollapsed, setCollapsed] = useState(collapsed);
  return (
    <div
      className="w-62 rounded-content border border-border bg-canvas p-2"
      data-testid="session-nav-state"
    >
      <SessionSidebarView
        collapsed={isCollapsed}
        forceActionsFor={forceActions ? list?.recent[0]?.id : undefined}
        list={list}
        loadingMore={false}
        loadMoreFailed={false}
        onArchive={() => {}}
        onLoadMore={() => {}}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onTogglePin={() => {}}
        pathname={pathname}
        verified={verified}
        workspaceSlug="acme"
      />
    </div>
  );
}
