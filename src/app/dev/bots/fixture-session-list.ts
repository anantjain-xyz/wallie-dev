import type {
  SidebarSession,
  SidebarSessionList,
} from "@/features/sessions/sidebar/session-sidebar-order";

// Plain data (no "use client"), so the server fixture page can pass it to client components.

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

/**
 * Two pins, then recents newest first: long titles, one still running, one
 * rejected, and enough of them that Show all makes the sidebar scroll.
 */
export const FIXTURE_SIDEBAR_SESSIONS: SidebarSessionList = {
  hasMore: false,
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
    fixtureSession(229, "Fix flaky checkout E2E test", "2026-12-23T08:12:00Z", {
      phaseStatus: "rejected",
    }),
    fixtureSession(227, "Migrate analytics charts to the new palette", "2026-12-22T17:30:00Z"),
    fixtureSession(225, "Document workspace secrets rotation", "2026-12-22T12:00:00Z", {
      phaseStatus: "approved",
    }),
    fixtureSession(
      224,
      "Let users pick the default model for Bots in a Workspace setting",
      "2026-12-22T11:00:00Z",
    ),
    fixtureSession(222, "Speed up the sessions ledger", "2026-12-22T10:00:00Z"),
    fixtureSession(221, "Retry failed publishes", "2026-12-22T09:00:00Z"),
    fixtureSession(219, "Show token usage per stage", "2026-12-21T16:00:00Z"),
    fixtureSession(217, "Tidy the empty states", "2026-12-21T12:00:00Z"),
    ...Array.from({ length: 30 }, (_, index) =>
      fixtureSession(190 - index, `Earlier session ${190 - index}`, "2026-12-19T12:00:00Z"),
    ),
  ],
};
