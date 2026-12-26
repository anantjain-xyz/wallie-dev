import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionsPage } from "@/features/sessions/list/sessions-page";
import type { SessionListPageData, SessionStageFacet } from "@/features/sessions/list/data";
import type { SessionSummary, SessionListItem } from "@/features/sessions/types";

const mocked = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocked.push,
    refresh: mocked.refresh,
    replace: mocked.replace,
  }),
}));

function renderPage(initialData: SessionListPageData) {
  return renderToStaticMarkup(
    createElement(OverlayProvider, null, createElement(SessionsPage, { initialData })),
  );
}

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary & SessionListItem {
  return {
    archivedAt: null,
    latestRunStatus: null,
    createdAt: "2026-06-07T10:00:00.000Z",
    currentArtifactVersion: 1,
    currentStageId: "stage-1",
    currentStageName: "Product",
    currentStagePosition: 0,
    currentStageSlug: "product",
    id: "11111111-1111-4111-8111-111111111111",
    linearIssueId: null,
    linearIssueUrl: null,
    number: 7,
    phaseStatus: "awaiting_review",
    pipelineId: "pipeline-1",
    promptMd: "Build the title editor",
    pullRequestCount: 0,
    pullRequests: [],
    rejectionCount: 0,
    repositoryFullName: null,
    title: "Editable Session",
    updatedAt: "2026-06-07T11:00:00.000Z",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    ...overrides,
  };
}

function makeStageFacets(sessions: (SessionSummary & SessionListItem)[]): SessionStageFacet[] {
  const facets = new Map<string, SessionStageFacet>();
  for (const session of sessions) {
    const facet = facets.get(session.currentStageSlug);
    if (facet) {
      facet.count += 1;
      continue;
    }

    facets.set(session.currentStageSlug, {
      count: 1,
      name: session.currentStageName,
      position: session.currentStagePosition,
      slug: session.currentStageSlug,
    });
  }

  return [...facets.values()];
}

function makeSessionListData(
  sessions: (SessionSummary & SessionListItem)[] = [makeSession()],
  overrides: Partial<SessionListPageData> = {},
): SessionListPageData {
  return {
    hasAnySession: sessions.length > 0,
    hasMore: false,
    nextCursor: null,
    onboarding: null,
    queryState: {
      cursor: null,
      query: "",
      scope: "active",
      sort: "updated",
      stageSlug: null,
    },
    scopeFacets: {
      active: sessions.filter((session) => session.archivedAt === null).length,
      all: sessions.length,
      archived: sessions.filter((session) => session.archivedAt !== null).length,
    },
    sessions,
    stageFacets: makeStageFacets(sessions),
    totalCount: sessions.length,
    workspace: {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Acme",
      slug: "acme",
    },
    ...overrides,
  };
}

describe("SessionsPage", () => {
  it("renders an accessible title edit affordance without removing row navigation", () => {
    const html = renderPage(makeSessionListData());

    expect(html).toContain('href="/w/acme/sessions/7?returnTo=');
    expect(html).toContain("session-list-row");
    expect(html).toContain("Open session #7: Editable Session");
    expect(html).toContain('aria-label="Actions for session #7"');
    expect(html).not.toContain('aria-label="Session #7 title"');
  });

  it("renders stage filters from facets independent of the current page rows", () => {
    const data = makeSessionListData(
      [
        makeSession({
          currentStageName: "Build",
          currentStagePosition: 1,
          currentStageSlug: "build",
          number: 1,
        }),
      ],
      {
        stageFacets: [
          { count: 12, name: "Plan", position: 0, slug: "plan" },
          { count: 1, name: "Build", position: 1, slug: "build" },
          { count: 4, name: "Land", position: 3, slug: "land" },
        ],
      },
    );
    const html = renderPage(data);

    expect(html).toContain("All stages");
  });

  it("renders a real title link instead of an absolute overlay around row controls", () => {
    const html = renderPage(
      makeSessionListData([
        makeSession({
          title:
            "A long session title that should remain readable across three lines before it is truncated",
        }),
      ]),
    );

    expect(html).toContain('href="/w/acme/sessions/7?returnTo=');
    expect(html).not.toContain("absolute inset-0");
    expect(html).toContain("A long session title");
    expect(html).toContain("sessions-ledger-session-summary");
    expect(html).toContain("sessions-ledger-session-title-clip");
    expect(html).toContain("sessions-ledger-session-title");
    expect(html).toContain("sessions-ledger-title-flow");
    expect(html).not.toContain("md:truncate");
  });
});
