"use client";

import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";

import {
  SessionSidebarContext,
  SessionSidebarEnabledContext,
} from "@/features/sessions/sidebar/session-sidebar-context";
import { SessionSidebarView } from "@/features/sessions/sidebar/session-sidebar-list";
import type {
  SidebarSession,
  SidebarSessionList,
} from "@/features/sessions/sidebar/session-sidebar-order";
import type {
  SessionSidebarSnapshot,
  SessionSidebarSubscription,
} from "@/features/sessions/sidebar/session-sidebar-subscription";

function fixtureSession(
  n: number,
  title: string,
  updatedAt: string,
  patch: Partial<SidebarSession> = {},
): SidebarSession {
  return {
    factoryId: "00000000-0000-4000-8000-00000000fac7",
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    number: n,
    phaseStatus: "awaiting_review",
    pinnedAt: null,
    title,
    updatedAt,
    ...patch,
  };
}

/** Two pins, then recents newest first: one long title, one still running. */
export const FIXTURE_SIDEBAR_SESSIONS: SidebarSessionList = {
  hasMore: true,
  pinned: [
    fixtureSession(212, "Release checklist for 2.4", "2026-12-22T15:00:00Z", {
      pinnedAt: "2026-12-23T09:00:00Z",
    }),
    fixtureSession(198, "Billing webhooks retry policy", "2026-12-20T11:00:00Z", {
      pinnedAt: "2026-12-21T09:00:00Z",
    }),
  ],
  recent: [
    fixtureSession(
      231,
      "Set up Apple TestFlight credentials for the mobile release",
      "2026-12-23T10:05:00Z",
    ),
    fixtureSession(230, "Add pinning and archiving to sidebar sessions", "2026-12-23T09:40:00Z", {
      phaseStatus: "in_progress",
    }),
    fixtureSession(229, "Fix flaky checkout E2E test", "2026-12-23T08:12:00Z"),
    fixtureSession(227, "Migrate analytics charts to the new palette", "2026-12-22T17:30:00Z"),
    fixtureSession(225, "Document workspace secrets rotation", "2026-12-22T12:00:00Z", {
      phaseStatus: "approved",
    }),
  ],
};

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
