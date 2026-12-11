// @vitest-environment jsdom

import type { ComponentProps } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { TOOLTIP_DELAY_MS } from "@/components/ui/portal-root";
import { SessionsPage } from "@/features/sessions/list/sessions-page";
import type { SessionListPageData } from "@/features/sessions/list/data";

const mocked = vi.hoisted(() => ({
  destructiveConfirmationDialogRender: vi.fn(),
  push: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("@/components/ui/destructive-confirmation-dialog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/destructive-confirmation-dialog")>();
  return {
    ...actual,
    DestructiveConfirmationDialog: (
      props: ComponentProps<typeof actual.DestructiveConfirmationDialog>,
    ) => {
      mocked.destructiveConfirmationDialogRender(props);
      return <actual.DestructiveConfirmationDialog {...props} />;
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocked.push,
    prefetch: mocked.prefetch,
    refresh: mocked.refresh,
    replace: mocked.replace,
  }),
}));

const initialData: SessionListPageData = {
  hasAnySession: true,
  hasMore: false,
  nextCursor: null,
  onboarding: null,
  queryState: {
    cursor: null,
    query: "",
    scope: "active",
    sort: "updated",
    stageSlug: "build",
  },
  sessions: [
    {
      archivedAt: null,
      latestRunStatus: null,
      createdAt: "2026-07-18T10:00:00.000Z",
      currentArtifactVersion: 1,
      currentStageId: "stage-build",
      currentStageName: "Build",
      currentStagePosition: 1,
      currentStageSlug: "build",
      id: "00000000-0000-4000-8000-000000000001",
      linearIssueId: "OP-339",
      linearIssueUrl: null,
      number: 339,
      phaseStatus: "awaiting_review",
      pipelineId: "pipeline-default",
      pullRequestCount: 0,
      pullRequests: [],
      rejectionCount: 0,
      repositoryFullName: "acme/wallie",
      title: "Label forms and filters",
      updatedAt: "2026-07-18T11:00:00.000Z",
      workspaceId: "00000000-0000-4000-8000-000000000002",
    },
  ],
  scopeFacets: { active: 1, all: 1, archived: 0 },
  stageFacets: [{ count: 1, name: "Build", position: 1, slug: "build" }],
  totalCount: 1,
  workspace: {
    id: "00000000-0000-4000-8000-000000000002",
    name: "Acme",
    slug: "acme",
  },
};

beforeEach(() => {
  class ResizeObserverStub {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  mocked.destructiveConfirmationDialogRender.mockReset();
  mocked.push.mockReset();
  mocked.refresh.mockReset();
  mocked.replace.mockReset();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("SessionsPage accessibility", () => {
  it("labels Search, scope radios, Stage, Status, Sort, and Clear with selected semantics", async () => {
    const user = userEvent.setup();
    render(
      <OverlayProvider>
        <main>
          <SessionsPage initialData={initialData} />
        </main>
      </OverlayProvider>,
    );

    expect(screen.getByRole("radiogroup", { name: "Session scope" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Not archived 1" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const stageCombo = screen.getByRole("combobox", { name: "Filter by stage" });
    expect(stageCombo).toBeInTheDocument();
    expect(stageCombo).toHaveTextContent("Build");
    expect(screen.getByRole("combobox", { name: "Filter by status" })).toHaveTextContent(
      "All statuses",
    );
    expect(screen.getByRole("combobox", { name: "Sort sessions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset filters" })).toHaveAccessibleDescription(
      "Clears search and restores the default scope and sort.",
    );

    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });
    expect(search).toHaveAccessibleDescription("For example: session #42 or Linear issue OP-517.");
    await user.type(search, "OP-339{Enter}");
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?stage=build&q=OP-339", {
      scroll: false,
    });

    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions", { scroll: false });
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it("renders Active as the clear-free default scope", () => {
    render(
      <OverlayProvider>
        <main>
          <SessionsPage
            initialData={{
              ...initialData,
              queryState: { ...initialData.queryState, stageSlug: null },
            }}
          />
        </main>
      </OverlayProvider>,
    );

    expect(screen.getByRole("radio", { name: "Not archived 1" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();
  });

  it("restores Search focus after Clear navigation remounts the keyed input", async () => {
    const user = userEvent.setup();
    const dataWithQuery: SessionListPageData = {
      ...initialData,
      queryState: { ...initialData.queryState, query: "OP-339" },
    };
    const { rerender } = render(
      <OverlayProvider>
        <main>
          <SessionsPage initialData={dataWithQuery} />
        </main>
      </OverlayProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions", { scroll: false });

    rerender(
      <OverlayProvider>
        <main>
          <SessionsPage
            initialData={{
              ...dataWithQuery,
              queryState: {
                ...dataWithQuery.queryState,
                query: "",
                scope: "active",
                stageSlug: null,
              },
            }}
          />
        </main>
      </OverlayProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByRole("searchbox", {
          name: "Search sessions by title, prompt, session number, or Linear issue key",
        }),
      ).toHaveFocus(),
    );
  });

  it("keeps every status scope addressable and resets cursors on navigation", async () => {
    const user = userEvent.setup();
    render(
      <OverlayProvider>
        <main>
          <SessionsPage
            initialData={{
              ...initialData,
              queryState: {
                cursor: "stale-cursor",
                query: "OP-339",
                scope: "active",
                sort: "oldest",
                stageSlug: "build",
              },
            }}
          />
        </main>
      </OverlayProvider>,
    );

    await user.click(screen.getByRole("radio", { name: "Archived 0" }));
    expect(mocked.push).toHaveBeenLastCalledWith(
      "/w/acme/sessions?stage=build&q=OP-339&scope=archived&sort=oldest",
      { scroll: false },
    );

    await user.click(screen.getByRole("radio", { name: "All sessions 1" }));
    expect(mocked.push).toHaveBeenLastCalledWith(
      "/w/acme/sessions?stage=build&q=OP-339&scope=all&sort=oldest",
      { scroll: false },
    );

    await user.click(screen.getByRole("radio", { name: "Not archived 1" }));
    expect(mocked.push).toHaveBeenLastCalledWith(
      "/w/acme/sessions?stage=build&q=OP-339&sort=oldest",
      { scroll: false },
    );
  });

  it("lazily mounts archive AlertDialog on demand, restores focus on cancel, confirms, and passes axe", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    render(
      <OverlayProvider>
        <main>
          <SessionsPage initialData={initialData} />
        </main>
      </OverlayProvider>,
    );

    expect(mocked.destructiveConfirmationDialogRender).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    const trigger = screen.getByRole("button", { name: "Actions for session #339" });
    await user.click(trigger);
    expect(await screen.findByRole("menu", { name: "Actions for session #339" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toHaveFocus();
    // Touch cannot open the title tooltip, so the menu carries the full title
    // (shown on coarse pointers only) without adding a focus stop.
    const fullTitle = within(screen.getByRole("menu")).getByText("Label forms and filters");
    expect(fullTitle).toHaveClass("hidden", "pointer-coarse:block");
    expect(fullTitle).not.toHaveAttribute("role", "menuitem");
    expect(
      screen.getByRole("menuitem", { name: "Archive session" }).querySelector("svg"),
    ).not.toBeNull();
    expect(mocked.destructiveConfirmationDialogRender).not.toHaveBeenCalled();

    await user.keyboard("{End}{Enter}");
    expect(screen.queryByRole("menu", { name: "Actions for session #339" })).toBeNull();
    expect(mocked.destructiveConfirmationDialogRender).toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toBeVisible();
    expect(screen.getByRole("button", { name: "Archive session" })).toBeVisible();

    const openDialogAxe = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(openDialogAxe.violations).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(mocked.destructiveConfirmationDialogRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ open: false }),
    );

    const closedDialogAxe = await axe.run(screen.getByRole("main"), {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(closedDialogAxe.violations).toEqual([]);

    await user.click(trigger);
    expect(await screen.findByRole("menu", { name: "Actions for session #339" })).toBeVisible();
    await user.keyboard("{End}{Enter}");
    expect(await screen.findByRole("alertdialog")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Archive session" }));
    expect(screen.queryByRole("link", { name: /Open session #339/ })).toBeNull();
    expect(screen.getByText("Archiving session #339…", { exact: true })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("searchbox")).toHaveFocus());

    const pendingArchiveAxe = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(pendingArchiveAxe.violations).toEqual([]);
  });

  it("shows a page-local fallback when a local archive hides the last row", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    render(
      <OverlayProvider>
        <main>
          <SessionsPage
            initialData={{
              ...initialData,
              queryState: { ...initialData.queryState, stageSlug: null },
            }}
          />
        </main>
      </OverlayProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Actions for session #339" });
    await user.click(trigger);
    expect(await screen.findByRole("menu", { name: "Actions for session #339" })).toBeVisible();
    await user.keyboard("{End}{Enter}");
    expect(await screen.findByRole("alertdialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Archive session" }));

    expect(await screen.findByText("Nothing left on this page")).toBeVisible();
    expect(screen.getByRole("link", { name: "View all sessions" })).toHaveAttribute(
      "href",
      "/w/acme/sessions?scope=all",
    );
    expect(screen.queryByText("No sessions yet")).toBeNull();
    expect(screen.queryByText("Everything’s neatly archived")).toBeNull();
    expect(screen.queryByRole("link", { name: /New session/ })).toBeNull();
  });

  it("renders ledger columns and keeps only the title as the detail link", () => {
    render(
      <OverlayProvider>
        <main>
          <SessionsPage initialData={initialData} />
        </main>
      </OverlayProvider>,
    );

    expect(screen.getByRole("table", { name: "Sessions" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((node) => node.textContent)).toEqual([
      "Session",
      "Stage",
      "Status",
      "Repository",
      "Updated",
      "Actions",
    ]);
    expect(screen.getAllByText("acme/wallie").length).toBeGreaterThanOrEqual(1);
    expect(document.querySelector(".sessions-ledger-cell-repository")).toHaveTextContent(
      "acme/wallie",
    );
    const detailHref = new URL(
      (screen.getByRole("link", { name: /Open session #339/ }) as HTMLAnchorElement).href,
    );
    expect(detailHref.pathname).toBe("/w/acme/sessions/339");
    expect(detailHref.searchParams.get("returnTo")).toBe(
      "/w/acme/sessions?stage=build&scope=active",
    );
    expect(screen.queryByRole("link", { name: /Archive/ })).toBeNull();
  });

  it("widens an empty filtered search on the same term, even when a stage has no matches", () => {
    render(
      <OverlayProvider>
        <SessionsPage
          factoryName="Payments"
          factoryQuery="payments-id"
          initialData={{
            ...initialData,
            sessions: [],
            queryState: { ...initialData.queryState, query: "#42", status: "failed" },
            stageFacets: [{ count: 0, name: "Build", position: 1, slug: "build" }],
          }}
        />
      </OverlayProvider>,
    );
    expect(screen.getByRole("combobox", { name: "Filter by stage" })).toHaveTextContent("Build");
    expect(screen.getByRole("combobox", { name: "Filter by status" })).toHaveTextContent("Failed");
    expect(screen.getByRole("radio", { name: /^Not archived / })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByText(/^Scope:/)).toBeNull();
    const recovery = screen.getByRole<HTMLAnchorElement>("link", {
      name: "Search across factories",
    });
    const target = new URL(recovery.href);
    expect(target.pathname).toBe("/w/acme/sessions");
    expect(Object.fromEntries(target.searchParams)).toEqual({
      factory: "all",
      q: "#42",
      scope: "active",
      stage: "build",
      status: "failed",
    });
  });

  it("retains all applied filters and the cursor in the detail return link", () => {
    render(
      <OverlayProvider>
        <SessionsPage
          factoryId="default-id"
          initialData={{
            ...initialData,
            queryState: {
              cursor: "cursor-2",
              query: "#42 & release",
              scope: "all",
              sort: "number",
              stageSlug: "build",
              status: "awaiting_review",
            },
          }}
        />
      </OverlayProvider>,
    );
    const detail = screen.getByRole("link", { name: /Open session #339/ }) as HTMLAnchorElement;
    const href = new URL(
      new URL(detail.href).searchParams.get("returnTo")!,
      window.location.origin,
    );
    expect(href.pathname).toBe("/w/acme/sessions");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      cursor: "cursor-2",
      factory: "default-id",
      q: "#42 & release",
      scope: "all",
      sort: "number",
      stage: "build",
      status: "awaiting_review",
    });
    expect(screen.getByText("Later page · 1 session")).toBeVisible();
    const first = screen.getByRole("link", { name: "Back to first page" }) as HTMLAnchorElement;
    href.searchParams.delete("cursor");
    expect(new URL(first.href).searchParams.toString()).toBe(href.searchParams.toString());
  });

  it("opens the row actions as a bottom sheet below sm and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: () => undefined,
        matches: query === "(max-width: 39.99rem)",
        media: query,
        removeEventListener: () => undefined,
      })),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    render(
      <OverlayProvider>
        <main>
          <SessionsPage initialData={initialData} />
        </main>
      </OverlayProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Actions for session #339" });
    await user.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "#339 Label forms and filters" });
    expect(sheet).toHaveClass("ui-dialog-sheet");
    expect(screen.queryByRole("menu")).toBeNull();
    const actions = within(
      within(sheet).getByRole("group", { name: "Actions for session #339" }),
    ).getAllByRole("button");
    expect(actions.map((action) => action.textContent)).toEqual(["Rename", "Archive session"]);
    for (const action of actions) expect(action).toHaveClass("min-h-12!", "w-full");
    expect(actions[1]).toHaveClass("text-danger");

    // The pointer still rests on the trigger. Its tooltip must not open over the sheet
    // once the hover delay passes, or Escape would close the tooltip instead of the sheet.
    await act(() => new Promise((resolve) => setTimeout(resolve, TOOLTIP_DELAY_MS + 100)));
    expect(screen.queryByRole("tooltip")).toBeNull();

    const openSheetAxe = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(openSheetAxe.violations).toEqual([]);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());

    // Destructive actions keep the existing confirmation.
    await user.keyboard("{Enter}");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Archive session" }),
    );
    expect(await screen.findByRole("alertdialog")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());

    await user.click(trigger);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Rename" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Session #339 title" })).toHaveFocus(),
    );
  });

  it("restores title-link focus when inline rename is canceled", async () => {
    const user = userEvent.setup();
    render(
      <OverlayProvider>
        <SessionsPage initialData={initialData} />
      </OverlayProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Actions for session #339" }));
    await user.keyboard("{Home}{Enter}");
    expect(screen.getByRole("textbox", { name: "Session #339 title" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("link", { name: /Open session #339/ })).toHaveFocus();
  });

  it.each([
    {
      name: "shows the accepted title and refreshes server ordering",
      newerServerRow: false,
      expectedTitle: "Accepted title",
    },
    {
      name: "does not replay a stale committed title over newer server data",
      newerServerRow: true,
      expectedTitle: "Newer server title",
    },
  ])("$name", async ({ newerServerRow, expectedTitle }) => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise),
    );
    const row = initialData.sessions[0]!;
    const ledger = (session: typeof row) => (
      <OverlayProvider>
        <SessionsPage initialData={{ ...initialData, sessions: [session] }} />
      </OverlayProvider>
    );
    const { rerender } = render(ledger(row));

    await user.click(screen.getByRole("button", { name: "Actions for session #339" }));
    await user.keyboard("{Home}{Enter}");
    const title = screen.getByRole("textbox", { name: "Session #339 title" });
    await user.clear(title);
    await user.type(title, "Optimistic title");
    await user.click(screen.getByRole("button", { name: "Save title for session #339" }));
    expect(screen.getByRole("link", { name: "Open session #339: Optimistic title" })).toBeVisible();

    if (newerServerRow) {
      rerender(ledger({ ...row, title: "Newer server title", updatedAt: "2026-07-18T13:00:00Z" }));
    }
    await act(async () => {
      pending.resolve(
        Response.json({
          id: row.id,
          title: "Accepted title",
          updatedAt: "2026-07-18T12:00:00Z",
        }),
      );
    });

    expect(screen.getByRole("link", { name: `Open session #339: ${expectedTitle}` })).toBeVisible();
    expect(mocked.refresh).toHaveBeenCalledTimes(newerServerRow ? 0 : 1);
  });
});
