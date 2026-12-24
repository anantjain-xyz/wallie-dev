"use client";

import { useState, type ReactNode } from "react";

import { WorkspaceNavigation } from "@/components/app-shell/navigation-motion";
import { ShellNavIcon } from "@/components/app-shell/workspace-sidebar";
import { SessionSidebarContext } from "@/features/sessions/sidebar/session-sidebar-context";
import { SessionSidebarView } from "@/features/sessions/sidebar/session-sidebar-list";
import type { SidebarSessionList } from "@/features/sessions/sidebar/session-sidebar-order";
import type {
  SessionSidebarSnapshot,
  SessionSidebarSubscription,
} from "@/features/sessions/sidebar/session-sidebar-subscription";
import { cn } from "@/lib/utils";

import { FIXTURE_SIDEBAR_SESSIONS } from "./fixture-session-list";

/** A stand-in for the browser subscription that always answers `list`, whole. */
function fixtureSubscription(list: SidebarSessionList): SessionSidebarSubscription {
  let snapshot: SessionSidebarSnapshot = {
    list,
    loadingMore: false,
    loadMoreFailed: false,
    showAll: false,
    status: "ready",
  };
  const initial = snapshot;
  const listeners = new Set<() => void>();
  const handle = { confirm: () => {}, revert: () => {} };
  return {
    applyOverride: () => handle,
    dispose: () => {},
    getServerSnapshot: () => initial,
    getSnapshot: () => snapshot,
    refresh: () => {},
    setShowAll: (showAll) => {
      snapshot = { ...snapshot, showAll };
      for (const listener of listeners) listener();
    },
    start: () => () => {},
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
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
    <SessionSidebarContext.Provider value={subscription}>{children}</SessionSidebarContext.Provider>
  );
}

/** One state of the session list under its Sessions row, at the sidebar's width. */
export function FixtureSessionNavState({
  collapsed = false,
  current,
  forceActions = false,
  list,
  verified = true,
}: {
  collapsed?: boolean;
  /** The number of the open session, whose row carries the highlight. */
  current?: number;
  /** Shows the first recent's actions as hover would (the capture cannot hover). */
  forceActions?: boolean;
  list: SidebarSessionList | null;
  verified?: boolean;
}) {
  const pathname = current ? `/w/acme/sessions/${current}` : "/w/acme/inbox";
  const [isCollapsed, setCollapsed] = useState(collapsed);
  const [showAll, setShowAll] = useState(false);
  return (
    <div
      className="w-62 rounded-panel border border-(--panel-edge) bg-panel shadow-(--shadow-panel) p-2"
      data-testid="session-nav-state"
    >
      <WorkspaceNavigation pathname={pathname}>
        <div>
          <a
            aria-current={current ? "page" : undefined}
            className={cn(
              "ui-shell-nav-link w-full min-w-0 gap-2.5",
              current && "ui-shell-nav-link-active font-semibold",
            )}
            href="#sessions"
          >
            <ShellNavIcon id="sessions" />
            Sessions
          </a>
          <SessionSidebarView
            collapsed={isCollapsed}
            forceActionsFor={forceActions ? list?.recent[0]?.id : undefined}
            list={list}
            loadingMore={false}
            loadMoreFailed={false}
            onArchive={() => {}}
            onShowAll={setShowAll}
            onToggleCollapsed={() => setCollapsed((value) => !value)}
            onTogglePin={() => {}}
            pathname={pathname}
            showAll={showAll}
            verified={verified}
            workspaceSlug="acme"
          />
        </div>
      </WorkspaceNavigation>
    </div>
  );
}
