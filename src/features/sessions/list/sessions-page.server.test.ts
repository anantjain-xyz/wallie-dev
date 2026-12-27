import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionListPageData } from "@/features/sessions/list/data";
import { listedSession } from "@/features/sessions/list/session-list-item.fixtures";
import { SessionsPage } from "@/features/sessions/list/sessions-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  }),
}));

const makeSession = (index: number) =>
  listedSession({
    currentStageName: "Plan",
    id: `session-${index}`,
    number: index,
    title: `Session ${index}`,
    updatedAt: `2026-06-07T11:${String(index % 60).padStart(2, "0")}:00.000Z`,
  });

function makeData(count: number): SessionListPageData {
  const sessions = Array.from({ length: count }, (_, index) => makeSession(index + 1));
  return {
    hasAnySession: count > 0,
    nextCursor: null,
    onboarding: null,
    queryState: { cursor: null, query: "", scope: "active", sort: "updated", stageSlug: null },
    scopeFacets: { active: count, all: count, archived: 0 },
    sessions,
    stageFacets: count > 0 ? [{ count, name: "Plan", position: 0, slug: "plan" }] : [],
    workspace: {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Acme",
      slug: "acme",
    },
  };
}

const renderPage = (
  initialData: SessionListPageData,
  props: Partial<Parameters<typeof SessionsPage>[0]> = {},
) =>
  renderToStaticMarkup(
    createElement(OverlayProvider, null, createElement(SessionsPage, { initialData, ...props })),
  );

describe("Sessions ledger server render", () => {
  it("does not suggest clearing filters or creating a session when no active factory is available", () => {
    const data = makeData(0);
    data.queryState.query = "deploy";
    const render = (manageHref?: string) =>
      renderToStaticMarkup(
        createElement(SessionsPage, {
          emptyFactoryScope: { manageHref },
          factoryQuery: "all",
          initialData: data,
          readOnly: true,
        }),
      );
    const viewer = render();
    expect(viewer).toContain("No active factories available");
    expect(viewer).toContain("Ask a workspace admin for access.");
    expect(viewer).not.toContain("No matching sessions");
    expect(viewer).not.toContain("Clear search and filters");
    expect(viewer).not.toContain("New session");
    expect(viewer).not.toContain("Manage factories");
    const admin = render("/w/acme/settings/factories");
    expect(admin).toContain('href="/w/acme/settings/factories"');
    expect(admin).toContain("Manage factories");
    expect(admin).not.toContain("Ask a workspace admin for access.");
  });

  it("covers zero, one, and paginated fixtures", () => {
    const zero = renderPage(makeData(0));
    expect(zero).toContain("No sessions yet");

    const archivedOnlyDefault = renderPage({ ...makeData(0), hasAnySession: true });
    expect(archivedOnlyDefault).toContain("Everything’s neatly archived");
    expect(archivedOnlyDefault).not.toContain("No sessions yet—ready to build?");
    expect(archivedOnlyDefault).not.toContain("No matching sessions");

    const one = renderPage(makeData(1));
    expect(one.match(/session-list-row/g)?.length).toBe(1);
    expect(one).toContain("Session 1");

    const paginated = renderPage({
      ...makeData(2),
      nextCursor: "cursor-token",
    });
    expect(paginated).toContain("Older updates");
    expect(paginated).toContain("Next page");
    expect(paginated).toContain("First page");
    expect(paginated).toContain("cursor=cursor-token");

    const paginatedOldest = renderPage({
      ...makeData(2),
      nextCursor: "cursor-token",
      queryState: { ...makeData(2).queryState, sort: "oldest" },
    });
    expect(paginatedOldest).toContain("Newer updates");
    expect(paginatedOldest).toContain("sort=oldest");
  });

  it("shows an absolute calendar date for an old update without adding a focus target", () => {
    const data = makeData(2);
    data.sessions[1].updatedAt = "2026-01-01T11:00:00.000Z";
    const html = renderPage(data, { initialNow: "2026-06-07T11:30:00.000Z" });
    expect(html).toContain("29m ago");
    expect(html).toContain(">2026-01-01</time>");
    expect(html).toContain('aria-hidden="true" class="sessions-ledger-title-age"><time');
    expect(html).not.toContain("157d ago");
  });

  it("renders the compact meta line with a review pill, quiet status text and a non-link PR marker", () => {
    const data = makeData(3);
    data.sessions[0].repositoryFullName = "acme/very-long-repository-name";
    data.sessions[0].pullRequests = [
      {
        id: "pr-1",
        pullRequestNumber: 12,
        pullRequestUrl: "https://github.com/acme/repo/pull/12",
        repositoryFullName: "acme/repo",
      },
    ];
    data.sessions[1].phaseStatus = "in_progress";
    data.sessions[2].archivedAt = "2026-06-07T10:30:00.000Z";
    data.queryState.scope = "all";
    const html = renderPage(data, { initialNow: "2026-06-07T11:30:00.000Z" });
    const flows = [...html.matchAll(/class="sessions-ledger-title-flow">([\s\S]*?)<\/div>/g)].map(
      (match) => match[1],
    );
    expect(flows).toHaveLength(3);

    expect(flows[0]).toContain('<span class="font-mono">#1</span>');
    expect(flows[0]).toContain(
      '<span class="sessions-ledger-title-flow-review">Awaiting review</span>',
    );
    // The repeated per-row copy stays small (document byte budgets).
    expect(flows[0]).not.toContain("ui-status");
    // The PR marker is text, not a link; links stay in the desktop connections cell.
    expect(flows[0]).toContain("sessions-ledger-title-flow-pr");
    expect(flows[0]).toContain("PR #12");
    expect(flows[0]).not.toContain("<a ");
    expect(flows[0]).not.toContain("acme/very-long-repository-name");
    expect(html).toContain('href="https://github.com/acme/repo/pull/12"');

    // Other statuses stay quiet text.
    expect(flows[1]).toContain('<span class="font-medium">In progress</span>');
    expect(flows[1]).not.toContain("data-status=");

    // Archived rows stay identifiable on the meta line.
    // Archived precedes the shrinkable stage/factory so narrow rows never clip it.
    expect(flows[2]).toContain('data-status="archived"');
    expect(flows[2].indexOf('data-status="archived"')).toBeLessThan(flows[2].indexOf(">Plan<"));
  });

  it("keeps static row text in SSR HTML for 50 rows without absolute overlay links", () => {
    const html = renderPage(makeData(50));

    expect(html.match(/session-list-row/g)?.length).toBe(50);
    expect(html).toContain("Session 1");
    expect(html).toContain("Session 50");
    expect(html).toContain('href="/w/acme/sessions/1?returnTo=');
    expect(html).toContain('href="/w/acme/sessions/50?returnTo=');
    expect(html).not.toContain("absolute inset-0");
    expect(html).toContain("sessions-ledger-header");
    expect(html).toContain('role="table"');
    expect(html).toContain('role="columnheader"');
    expect(html).toContain("sessions-ledger-cell-label");
    expect(html).toContain(">Repository<");
    expect(html).not.toContain('aria-hidden="true" class="sessions-ledger-header"');
  });

  it("renders scoped empty states with honest actions and preserved scope", () => {
    const emptyData = (overrides: Partial<SessionListPageData> = {}) => ({
      ...makeData(0),
      ...overrides,
    });
    const queryState = (overrides: Partial<SessionListPageData["queryState"]>) => ({
      cursor: null,
      query: "",
      scope: "active" as const,
      sort: "updated" as const,
      stageSlug: null,
      ...overrides,
    });

    const pagedOut = renderPage(
      emptyData({
        hasAnySession: true,
        queryState: queryState({
          cursor: "cursor-token",
          query: "deploy",
          scope: "archived",
          sort: "oldest",
          stageSlug: "plan",
        }),
      }),
      { factoryQuery: "factory-9", showCreationOnboarding: false },
    );
    expect(pagedOut).toContain("End of the ledger");
    expect(pagedOut).toContain("Back to first page");
    expect(pagedOut).toContain("q=deploy");
    expect(pagedOut).toContain("scope=archived");
    expect(pagedOut).toContain("stage=plan");
    expect(pagedOut).toContain("sort=oldest");
    expect(pagedOut).toContain("factory=factory-9");
    expect(pagedOut).not.toContain("cursor=cursor-token");

    const filtered = renderPage(
      emptyData({
        hasAnySession: true,
        queryState: queryState({ query: "deploy", stageSlug: "plan" }),
      }),
      { factoryQuery: "factory-9", showCreationOnboarding: false },
    );
    expect(filtered).toContain("No matching sessions");
    expect(filtered).toContain("Clear search and filters");
    expect(filtered).toContain("Search across factories");
    expect(filtered).toContain("factory=factory-9");
    expect(filtered).toContain("q=deploy");
    expect(filtered).toContain("stage=plan");

    const filteredAllScope = renderPage(
      emptyData({
        hasAnySession: true,
        queryState: queryState({ query: "deploy", scope: "all" }),
      }),
    );
    expect(filteredAllScope).toContain("Clear search and filters");
    expect(filteredAllScope).toContain("scope=all");

    const filteredArchived = renderPage(
      emptyData({
        hasAnySession: true,
        queryState: queryState({ query: "deploy", scope: "archived", sort: "oldest" }),
      }),
      { factoryQuery: "factory-9", showCreationOnboarding: false },
    );
    expect(filteredArchived).toContain("Show unarchived sessions");
    expect(filteredArchived).toContain(
      'href="/w/acme/sessions?sort=oldest&amp;scope=active&amp;factory=factory-9"',
    );

    const noSessionsSingle = renderPage(emptyData(), {
      factoryQuery: "factory-9",
      showCreationOnboarding: false,
    });
    expect(noSessionsSingle).toContain("This factory is quiet so far");
    expect(noSessionsSingle).toContain("View sessions across factories");
    expect(noSessionsSingle).toContain('href="/w/acme/sessions?factory=all"');
    expect(noSessionsSingle).not.toContain("New session");

    const noSessionsAggregate = renderPage(emptyData(), {
      factoryQuery: "all",
      showCreationOnboarding: false,
    });
    expect(noSessionsAggregate).toContain("No sessions across these factories yet");
    expect(noSessionsAggregate).not.toContain("View sessions across factories");
    expect(noSessionsAggregate).not.toContain("New session");

    const archivedSlice = renderPage(
      emptyData({
        hasAnySession: true,
        queryState: queryState({ scope: "archived" }),
      }),
      { factoryQuery: "factory-9", showCreationOnboarding: false },
    );
    expect(archivedSlice).toContain("Nothing in the archive yet");
    expect(archivedSlice).toContain("View all sessions");
    expect(archivedSlice).toContain("scope=all");
    expect(archivedSlice).toContain("factory=factory-9");
    expect(archivedSlice).not.toContain("New session");

    const allSliceEmpty = renderPage(
      emptyData({
        hasAnySession: true,
        queryState: queryState({ scope: "all" }),
      }),
      { factoryQuery: "factory-9", showCreationOnboarding: false },
    );
    expect(allSliceEmpty).toContain("This factory is quiet so far");
    expect(allSliceEmpty).toContain("View sessions across factories");
    expect(allSliceEmpty).not.toContain("Everything’s neatly archived");
    expect(allSliceEmpty).not.toContain("New session");
  });

  it("hydrates command bar and row islands instead of a monolithic page client", () => {
    const listDir = join(process.cwd(), "src/features/sessions/list");
    const pageSource = readFileSync(join(listDir, "sessions-page.tsx"), "utf8");
    const commandBarSource = readFileSync(join(listDir, "sessions-command-bar.tsx"), "utf8");
    const rowIslandSource = readFileSync(join(listDir, "session-row-actions.tsx"), "utf8");
    const rowShellSource = readFileSync(join(listDir, "session-ledger-row.tsx"), "utf8");

    expect(pageSource).not.toMatch(/^["']use client["']/m);
    expect(commandBarSource).toMatch(/^["']use client["']/m);
    expect(rowIslandSource).toMatch(/^["']use client["']/m);
    expect(rowShellSource).not.toMatch(/session=\{session\}/);
    expect(pageSource).not.toMatch(/SessionsCommandBar[^>]*initialData=\{initialData\}/);
    expect(commandBarSource).not.toContain("initialData.sessions");
    expect(commandBarSource).not.toContain("initialData.onboarding");

    const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(stylesheet).toMatch(/\.sessions-ledger-session-title::after \{[\s\S]*?inset: 0/);
    expect(stylesheet).toMatch(
      /\.sessions-ledger-title-flow-factory \{\s*flex: 1 1 0;\s*min-width: 0;/,
    );
  });
});
