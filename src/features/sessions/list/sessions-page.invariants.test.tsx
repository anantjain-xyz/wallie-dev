// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionListPageData } from "@/features/sessions/list/data";
import { SessionsPage } from "@/features/sessions/list/sessions-page";
import type { SessionListItem, SessionListQueryState } from "@/features/sessions/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch() {}, push() {}, refresh() {}, replace() {} }),
}));

const noFilters: SessionListQueryState = {
  cursor: null,
  query: "",
  scope: "active",
  sort: "updated",
  stageSlug: null,
};

function pageData(
  sessions: SessionListItem[],
  queryState: SessionListQueryState,
  overrides: Partial<SessionListPageData> = {},
): SessionListPageData {
  const count = sessions.length;
  return {
    hasAnySession: count > 0,
    hasMore: false,
    nextCursor: null,
    onboarding: null,
    queryState,
    scopeFacets: { active: count, all: count, archived: 0 },
    sessions,
    stageFacets: [],
    totalCount: count,
    workspace: { id: "workspace-1", name: "Acme", slug: "acme" },
    ...overrides,
  };
}

const FILTER_MISS = "No matching sessions";
const headingOf = (html: string) => {
  const page = document.createElement("div");
  page.innerHTML = html;
  // An empty state's title is the first text in its centered panel, whatever element it uses.
  return page.querySelector(".text-center > :is(h2, h3, p)")?.textContent ?? "";
};
const onOff = [false, true];

describe("empty sessions list", () => {
  const filters: Partial<SessionListQueryState>[] = [
    {},
    { query: "   " },
    { query: "deploy" },
    { stageSlug: "build" },
    { status: "failed" },
    { query: "deploy", stageSlug: "build", status: "failed" },
  ];
  type Request = {
    aggregate: boolean;
    hasAnySession: boolean;
    queryState: SessionListQueryState;
    showCreationOnboarding: boolean;
  };
  const requests: Request[] = [];
  for (const cursor of [null, "past-the-end"])
    for (const filter of filters)
      for (const scope of ["active", "archived", "all"] as const)
        for (const hasAnySession of onOff)
          for (const showCreationOnboarding of onOff)
            for (const aggregate of onOff)
              requests.push({
                aggregate,
                hasAnySession,
                queryState: { ...noFilters, ...filter, cursor, scope },
                showCreationOnboarding,
              });

  /** Why the page has no rows, or null for a state the list cannot return. */
  function causeOf(request: Request) {
    const { cursor, query, scope, stageSlug, status } = request.queryState;
    if (cursor) return "past the last page";
    if (query.trim() || stageSlug || status) return "filtered out";
    if (!request.hasAnySession) {
      if (request.showCreationOnboarding) return "never had a session";
      return request.aggregate ? "factories have no session" : "factory has no session";
    }
    // Sessions exist and nothing hides them, so the unfiltered list of all of them has rows.
    return scope === "all" ? null : `none ${scope}`;
  }
  const pageFor = ({ aggregate, hasAnySession, queryState, showCreationOnboarding }: Request) =>
    renderToStaticMarkup(
      <OverlayProvider>
        <SessionsPage
          factoryId="factory-2"
          factoryQuery={aggregate ? "all" : "factory-2"}
          initialData={pageData([], queryState, { hasAnySession })}
          showCreationOnboarding={showCreationOnboarding}
        />
      </OverlayProvider>,
    );

  // Fix: e167d053 (#743)
  it("blames filters exactly when a search, stage or status filter is active on the first page, and names every other cause differently", () => {
    const causeByHeading = new Map<string, Set<string>>();
    for (const request of requests) {
      const cause = causeOf(request);
      if (!cause) continue;
      const heading = headingOf(pageFor(request));
      expect(heading, JSON.stringify(request)).not.toBe("");
      expect(heading === FILTER_MISS, `${cause} says "${heading}"`).toBe(cause === "filtered out");
      causeByHeading.set(heading, (causeByHeading.get(heading) ?? new Set()).add(cause));
    }
    const shared = [...causeByHeading].filter(([, causes]) => causes.size > 1);
    expect(shared.map(([heading, causes]) => [heading, ...causes])).toEqual([]);
    expect(causeByHeading.size).toBe(7);
  });

  // Fix: b66a92c7 (#221)
  it("offers a first session, and never says that no sessions match, on the first unfiltered page of a default factory without sessions", () => {
    const empty = requests.filter(
      ({
        hasAnySession,
        queryState: { cursor, query, stageSlug, status },
        showCreationOnboarding,
      }) =>
        !hasAnySession &&
        showCreationOnboarding &&
        !cursor &&
        !query.trim() &&
        !stageSlug &&
        !status,
    );
    expect(empty).toHaveLength(12);
    for (const request of empty) {
      const page = pageFor(request);
      expect(headingOf(page)).not.toContain(FILTER_MISS);
      expect(headingOf(page)).toContain("No sessions yet");
      expect(page).toMatch(/<a [^>]*href="[^"]*\bcreate=1\b/);
    }
  });
});

describe("sessions page whose rows are all hidden here", () => {
  setUpOverlayDom();

  const session = (index: number, archived: boolean): SessionListItem => ({
    archivedAt: archived ? "2026-06-08T10:00:00.000Z" : null,
    createdAt: "2026-06-07T10:00:00.000Z",
    currentArtifactVersion: 1,
    currentStageId: "stage-1",
    currentStageName: "Plan",
    currentStagePosition: 0,
    currentStageSlug: "plan",
    id: `session-${index}`,
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number: index,
    phaseStatus: "awaiting_review",
    pipelineId: "pipeline-1",
    pullRequestCount: 0,
    pullRequests: [],
    rejectionCount: 0,
    repositoryFullName: null,
    title: `Session ${index}`,
    updatedAt: "2026-06-07T11:00:00.000Z",
    workspaceId: "workspace-1",
  });

  // Fix: e167d053 (#743)
  it("speaks only about this page, and links to the first page or to all sessions, however many rows were archived or restored", async () => {
    const pages = fc.record({
      cursor: fc.constantFrom(null, "later-page"),
      filter: fc.constantFrom({}, { query: "deploy" }, { stageSlug: "build" }),
      hasMore: fc.boolean(),
      rows: fc.integer({ max: 3, min: 1 }),
      // Under All sessions an archived row stays visible, so only these two scopes hide rows.
      scope: fc.constantFrom("active" as const, "archived" as const),
    });
    await fc.assert(
      fc.asyncProperty(pages, async ({ cursor, filter, hasMore, rows, scope }) => {
        cleanup();
        // The answer never arrives, so only the local, optimistic state is on screen.
        vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
        const archived = scope === "archived";
        const sessions = Array.from({ length: rows }, (_, index) => session(index + 1, archived));
        const queryState = { ...noFilters, ...filter, cursor, scope };
        const nextCursor = hasMore ? "next-page" : null;
        render(
          <OverlayProvider>
            <SessionsPage initialData={pageData(sessions, queryState, { hasMore, nextCursor })} />
          </OverlayProvider>,
        );
        const action = archived ? "Unarchive session" : "Archive session";
        for (const { number } of sessions) {
          expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
          const actions = screen.getByRole("button", { name: `Actions for session #${number}` });
          await act(async () => void fireEvent.keyDown(actions, { key: "ArrowDown" }));
          await act(
            async () => void fireEvent.click(screen.getByRole("menuitem", { name: action })),
          );
          if (!archived) {
            await screen.findByRole("alertdialog");
            await act(
              async () => void fireEvent.click(screen.getByRole("button", { name: action })),
            );
          }
        }
        const headings = screen.getAllByRole("heading", { level: 2 });
        expect(headings.map(({ textContent }) => textContent)).toEqual([
          "Nothing left on this page",
        ]);
        const panel = headings[0]!.parentElement!.parentElement!;
        const links = [...panel.querySelectorAll("a")].map((link) => {
          const params = new URL(link.href).searchParams;
          return [link.textContent, params.get("cursor"), params.get("scope"), params.get("q")];
        });
        expect(links).toEqual([
          cursor
            ? ["Back to first page", null, scope, queryState.query || null]
            : ["View all sessions", null, "all", null],
        ]);
      }),
      { numRuns: 12 },
    );
  });
});
