// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import { RunsList } from "@/features/wallie/runs-list";
import {
  parseRunsListQuery,
  runCatalogCostCell,
  runDurationLabel,
  orderRunsInFlight,
  summarizeRunsInFlight,
  runCatalogRowDetail,
  runListReturn,
  runsListPageHref,
} from "@/features/wallie/runs-list-state";
import { parseRunFailure } from "@/lib/pipeline/run-failure";

const mocked = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocked }));

const SESSION_ID = "b0000000-0000-4000-8000-000000000001";
const WORKSPACE_ID = "a0000000-0000-4000-8000-000000000001";
const FACTORY_ID = "a0000000-0000-4000-8000-000000000002";
const STAGE_ID = "c0000000-0000-4000-8000-000000000001";
const RUN_ID = "d0000000-0000-4000-8000-000000000001";
const now = "2026-11-14T21:00:00.000Z";
const run: WorkspaceRunCatalogItem = {
  id: RUN_ID,
  factoryId: FACTORY_ID,
  sessionId: SESSION_ID,
  sessionNumber: 42,
  sessionTitle: "Improve sign-in reliability",
  sessionRunHref: `/w/acme/sessions/42#wallie-run-${RUN_ID}`,
  attemptCount: 1,
  stageOrdinal: 2,
  newerRunId: null,
  stageId: STAGE_ID,
  stageName: "Build",
  modelProvider: "codex",
  modelName: "gpt-5.6",
  status: "success",
  interrupted: false,
  failure: null,
  createdAt: "2026-11-14T20:55:00.000Z",
  startedAt: "2026-11-14T20:55:00.000Z",
  finishedAt: "2026-11-14T20:58:00.000Z",
  lastActivityAt: "2026-11-14T20:58:00.000Z",
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalCostUsd: null,
    tokenProvenance: "unavailable",
    costProvenance: "unavailable",
    finalized: true,
  },
  transcript: {
    expiredAt: null,
    hasEvents: true,
    captureEnded: true,
    captureInterrupted: false,
  },
  recovery: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Runs list", () => {
  it("keeps the scoped Sessions recovery only in the unfiltered empty state", () => {
    render(
      <RunsList
        factoryQuery={FACTORY_ID}
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          state: { kind: "ready", page: { runs: [], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Runs", level: 1 })).toBeVisible();
    expect(screen.getByRole("link", { name: "View sessions" })).toHaveAttribute(
      "href",
      `/w/acme/sessions?factory=${FACTORY_ID}`,
    );
  });

  it("links distinct attempts to inspectors and keeps the session activity link", () => {
    const earlier = {
      ...run,
      id: "d0000000-0000-4000-8000-000000000002",
      attemptCount: 1,
      stageOrdinal: 1,
      status: "error" as const,
      usage: { ...run.usage, totalCostUsd: 0.125, costProvenance: "measured" as const },
    };
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          factoryNames: { [run.factoryId]: "Release lab" },
          state: { kind: "ready", page: { runs: [run, earlier], nextCursor: null } },
        }}
      />,
    );
    const latest = screen.getByRole("link", {
      name: "Improve sign-in reliability — Build, attempt 2",
    });
    expect(latest).toHaveAttribute("href", `/w/acme/runs/${RUN_ID}`);
    expect(latest.className).not.toMatch(/\bunderline\b/);
    expect(screen.getAllByRole("link", { name: "Session #42" })[0]?.className).not.toMatch(
      /\bunderline\b/,
    );
    expect(latest.closest("td")?.querySelectorAll("a")).toHaveLength(2);
    expect(
      screen
        .getByRole("link", { name: "Improve sign-in reliability — Build, attempt 1" })
        .getAttribute("href"),
    ).toBe(`/w/acme/runs/${earlier.id}`);
    const sessionLink = screen.getAllByRole("link", { name: "Session #42" })[0];
    expect(sessionLink?.getAttribute("href")).toBe(run.sessionRunHref);
    const identity = sessionLink?.parentElement;
    expect(identity).toHaveClass("whitespace-nowrap");
    expect(identity).toHaveTextContent("#42");
    expect(identity).toHaveTextContent("Build");
    expect(identity).toHaveTextContent("Attempt 2");
    expect(identity).not.toHaveTextContent("Release lab");
    expect(identity?.querySelector(".truncate")).toHaveTextContent("Build");
    expect(identity?.parentElement).toHaveTextContent("Release lab");
    expect(screen.getByText("2 runs on this page")).toBeTruthy();
    expect(screen.getAllByText(/Release lab/)).toHaveLength(2);
    expect(screen.getByText("$0.125")).toBeVisible();
    expect(screen.getAllByText("measured")).toHaveLength(1);
    // Unknown cost is never blank: the row without a reported amount says so.
    expect(screen.getByText("unavailable")).toBeVisible();
    expect(screen.getAllByText("3m 00s")).toHaveLength(2);
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Run",
      "Status",
      "Harness",
      "Duration",
      "Cost",
      "Started",
    ]);
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("preserves filters in older/latest links and pushes a new filtered page without its old cursor", () => {
    render(
      <RunsList
        initialNow={now}
        factoryQuery="all"
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {
            cursor: "previous",
            status: "error",
            provider: "codex",
            sessionId: SESSION_ID,
            stageId: STAGE_ID,
          },
          state: { kind: "ready", page: { runs: [run], nextCursor: "next_page" } },
        }}
      />,
    );
    const older = new URL(
      screen.getByRole("link", { name: "Older runs" }).getAttribute("href") ?? "",
      "http://localhost",
    );
    expect(Object.fromEntries(older.searchParams)).toEqual({
      cursor: "next_page",
      status: "error",
      provider: "codex",
      sessionId: SESSION_ID,
      stageId: STAGE_ID,
      factory: "all",
    });
    const latest = screen.getByRole("link", { name: "Latest runs" }).getAttribute("href");
    expect(latest).toContain("status=error");
    expect(latest).not.toContain("cursor=");

    const link = screen.getByRole("link", { name: /Improve sign-in reliability/ });
    const inspector = new URL(link.getAttribute("href")!, "https://wallie.test");
    expect(inspector.pathname).toBe(`/w/acme/runs/${RUN_ID}`);
    const back = runListReturn("acme", inspector.searchParams.get("fromRuns")!);
    expect(back?.label).toBe("Back to filtered runs");
    expect(Object.fromEntries(new URL(back!.href, "https://wallie.test").searchParams)).toEqual({
      cursor: "previous",
      status: "error",
      provider: "codex",
      sessionId: SESSION_ID,
      stageId: STAGE_ID,
      factory: "all",
    });

    fireEvent.click(screen.getByRole("combobox", { name: /^Status/ }));
    fireEvent.click(screen.getByRole("option", { name: "Canceled" }));
    expect(mocked.push).toHaveBeenCalledTimes(1);
    const destination = new URL(mocked.push.mock.calls[0]?.[0], "http://localhost");
    expect(Object.fromEntries(destination.searchParams)).toEqual({
      status: "canceled",
      provider: "codex",
      sessionId: SESSION_ID,
      stageId: STAGE_ID,
      factory: "all",
    });
    expect(mocked.push.mock.calls[0]?.[1]).toEqual({ scroll: false });
    expect(screen.getByRole("link", { name: "Clear filters" }).getAttribute("href")).toBe(
      "/w/acme/runs?factory=all",
    );
  });

  it("keeps active session/stage filters even when no rows are available", () => {
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: { sessionId: SESSION_ID, stageId: STAGE_ID },
          sessionOption: { id: SESSION_ID, label: "#42 Improve sign-in reliability" },
          stages: [{ id: STAGE_ID, label: "Build (archived) · Release" }],
          state: { kind: "ready", page: { runs: [], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByRole("heading", { name: "No runs match these filters" })).toBeTruthy();
    const sessionFilter = screen.getByRole("combobox", { name: "Session" }) as HTMLInputElement;
    expect(sessionFilter.value).toBe("#42 Improve sign-in reliability");
    expect(screen.getByRole("combobox", { name: /^Stage/ }).textContent).toContain(
      "Build (archived) · Release",
    );
    // One in the filter row and one as the empty state's own way out.
    const clear = screen.getAllByRole("link", { name: "Clear filters" });
    expect(clear).toHaveLength(2);
    expect(new Set(clear.map((link) => link.getAttribute("href")))).toEqual(
      new Set(["/w/acme/runs"]),
    );
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it.each(["reliability", "#42"])(
    "searches a factory for %s beyond the current page",
    async (query) => {
      const fetch = vi.fn(async () =>
        Response.json([{ id: SESSION_ID, label: "#42 Improve sign-in reliability" }]),
      );
      vi.stubGlobal("fetch", fetch);
      render(
        <RunsList
          initialNow={now}
          factoryQuery={FACTORY_ID}
          data={{
            workspaceId: WORKSPACE_ID,
            workspaceSlug: "acme",
            query: { status: "error" },
            state: { kind: "ready", page: { runs: [], nextCursor: null } },
          }}
        />,
      );
      const input = screen.getByRole("combobox", { name: "Session" }) as HTMLInputElement;
      fireEvent.change(input, { target: { value: query } });
      await screen.findByRole("option", { name: "#42 Improve sign-in reliability" });
      expect(fetch).toHaveBeenCalledWith(
        `/api/workspaces/${WORKSPACE_ID}/runs/session-options?${new URLSearchParams({ factory: FACTORY_ID, q: query })}`,
        expect.anything(),
      );
      expect(mocked.push).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input).toHaveAttribute("aria-expanded", "false");
      const destination = new URL(mocked.push.mock.calls[0]?.[0], "https://wallie.test");
      expect(Object.fromEntries(destination.searchParams)).toEqual({
        status: "error",
        factory: FACTORY_ID,
        sessionId: SESSION_ID,
      });
    },
  );

  it.each(["matches", "no matches"] as const)(
    "can explicitly select Any session by keyboard after a search with %s",
    async (outcome) => {
      const selected = { id: SESSION_ID, label: "#42 Improve sign-in reliability" };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(outcome === "matches" ? [selected] : [])),
      );
      render(
        <RunsList
          initialNow={now}
          factoryQuery={FACTORY_ID}
          data={{
            workspaceId: WORKSPACE_ID,
            workspaceSlug: "acme",
            query: { status: "error", sessionId: SESSION_ID },
            sessionOption: selected,
            state: { kind: "ready", page: { runs: [], nextCursor: null } },
          }}
        />,
      );
      const input = screen.getByRole("combobox", { name: "Session" }) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "reliability" } });
      if (outcome === "matches") {
        await screen.findByRole("option", { name: selected.label });
      } else {
        await screen.findByText("No matching sessions.");
        fireEvent.keyDown(input, { key: "Enter" });
        expect(input.value).toBe("reliability");
      }
      fireEvent.keyDown(input, { key: "ArrowUp" });
      const clearOption = screen.getByRole("option", { name: "Any session" });
      expect(clearOption).toHaveAttribute("data-highlighted");
      expect(clearOption).toHaveAttribute("aria-selected", "false");
      expect(input).toHaveAttribute("aria-activedescendant", clearOption.id);
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input).toHaveAttribute("aria-expanded", "false");
      const destination = new URL(mocked.push.mock.calls[0]?.[0], "https://wallie.test");
      expect(Object.fromEntries(destination.searchParams)).toEqual({
        status: "error",
        factory: FACTORY_ID,
      });
    },
  );

  it("keeps focus on the input and only applies a committed choice from the portaled listbox", async () => {
    const user = userEvent.setup();
    const selected = { id: SESSION_ID, label: "#42 Improve sign-in reliability" };
    const other = {
      id: "b0000000-0000-4000-8000-000000000002",
      label: "#43 Check release logs",
      factoryName: "Release lab",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json([selected, other])),
    );
    render(
      <PortalRootProvider>
        <RunsList
          initialNow={now}
          factoryQuery="all"
          data={{
            workspaceId: WORKSPACE_ID,
            workspaceSlug: "acme",
            query: {
              sessionId: SESSION_ID,
              status: "error",
              cursor: "previous",
              limit: 20,
              agentId: RUN_ID,
              agentPromptRevisionId: STAGE_ID,
            },
            sessionOption: selected,
            state: { kind: "ready", page: { runs: [], nextCursor: null } },
          }}
        />
      </PortalRootProvider>,
    );
    const input = screen.getByRole("combobox", { name: "Session" });
    await user.click(input);
    const match = await screen.findByRole("option", {
      name: /#43 Check release logs.*Release lab/,
    });
    const listbox = screen.getByRole("listbox", { name: "Session matches" });
    expect(listbox.closest("[data-wallie-overlay-root]")).not.toBeNull();
    expect(listbox.closest(".ui-select-content")).not.toBeNull();
    expect(input).toHaveAttribute("aria-controls", listbox.id);
    const committed = screen.getByRole("option", { name: selected.label });
    expect(committed).toHaveAttribute("aria-selected", "true");
    expect(committed.querySelector("svg")).toBeInTheDocument();
    await user.hover(match);
    expect(match).toHaveAttribute("data-highlighted");
    expect(match).toHaveAttribute("aria-selected", "false");
    expect(input).toHaveAttribute("aria-activedescendant", match.id);
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(mocked.push).not.toHaveBeenCalled();
    expect(listbox).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(input).toHaveFocus();
    expect(input).toHaveValue(selected.label);
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(listbox).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}");
    await user.click(await screen.findByRole("option", { name: /Check release logs/ }));
    expect(input).toHaveFocus();
    expect(mocked.push).toHaveBeenCalledOnce();
    const destination = new URL(mocked.push.mock.calls[0]?.[0], "https://wallie.test");
    expect(Object.fromEntries(destination.searchParams)).toEqual({
      status: "error",
      factory: "all",
      sessionId: other.id,
      limit: "20",
      agentId: RUN_ID,
      agentPromptRevisionId: STAGE_ID,
    });
  });

  it("debounces and aborts search, ignores superseded results, and keeps an unavailable ID on error", async () => {
    vi.useFakeTimers();
    const stale = Promise.withResolvers<Response>();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: { sessionId: SESSION_ID },
          state: { kind: "ready", page: { runs: [], nextCursor: null } },
        }}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Session" });
    expect(input).toHaveValue("Session unavailable");
    fireEvent.change(input, { target: { value: "  first  " } });
    expect(screen.getByText("Searching sessions…")).toBeInTheDocument();
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(179));
    expect(fetch).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/${WORKSPACE_ID}/runs/session-options?factory=all&q=first`,
      { cache: "no-store", signal: expect.any(AbortSignal) },
    );
    fireEvent.change(input, { target: { value: "second" } });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => {
      stale.resolve(Response.json([{ id: SESSION_ID, label: "Stale session" }]));
      await vi.advanceTimersByTimeAsync(180);
    });
    expect(screen.queryByRole("option", { name: "Stale session" })).not.toBeInTheDocument();
    expect(screen.getByText(/Couldn’t load sessions/)).toBeInTheDocument();
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);

    fireEvent.change(input, { target: { value: "third" } });
    await act(() => vi.advanceTimersByTimeAsync(180));
    fireEvent.keyDown(input, { key: "Escape" });
    expect(fetch.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
    expect(input).toHaveValue("Session unavailable");
    expect(screen.queryByRole("listbox", { name: "Session matches" })).not.toBeInTheDocument();
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("labels unavailable choices and clears the filters and cursor without changing factory", () => {
    render(
      <RunsList
        initialNow={now}
        factoryQuery={FACTORY_ID}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {
            cursor: "previous",
            status: "error",
            sessionId: SESSION_ID,
            stageId: STAGE_ID,
            limit: 10,
          },
          state: { kind: "ready", page: { runs: [], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Session" })).toHaveValue("Session unavailable");
    expect(screen.getByRole("combobox", { name: /^Stage/ })).toHaveTextContent("Stage unavailable");
    const href = screen.getAllByRole("link", { name: "Clear filters" })[0]!.getAttribute("href");
    expect(Object.fromEntries(new URL(href!, "https://wallie.test").searchParams)).toEqual({
      factory: FACTORY_ID,
      limit: "10",
    });
  });

  it("shows an allowlisted cause and the queued retry time on a failed row", () => {
    const retryAt = "2026-11-14T21:04:00.000Z";
    const failed: WorkspaceRunCatalogItem = {
      ...run,
      status: "error",
      failure: parseRunFailure(
        '{"version":1,"code":"budget","category":"budget","text":"private details"}',
      ),
      recovery: {
        metadataAvailable: true,
        queue: {
          state: "retry_scheduled",
          status: "queued",
          attemptCount: 1,
          scheduledAt: retryAt,
        },
        publication: null,
        sourceRecoveryRequired: false,
        retryCheckpointAvailable: false,
        activity: { state: "unknown", observedAt: now, thresholdMs: 900_000 },
        worker: {
          state: "unobserved",
          deadlineAt: null,
          dispatchedAt: null,
          executionStartedAt: null,
        },
      },
    };
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: { status: "error" },
          state: { kind: "ready", page: { runs: [failed], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByText("Execution limit")).toBeTruthy();
    // The phone row's one cause line adds the allowlisted sentence, never the raw payload.
    const causeLine = screen.getByText(/execution budget was exhausted/);
    expect(causeLine).toHaveClass("md:hidden");
    expect(causeLine.parentElement).toHaveClass("max-md:truncate", "max-md:col-span-3");
    expect(screen.getByText(/Retry scheduled/).querySelector("time")?.dateTime).toBe(retryAt);
    expect(screen.queryByText(/private details/)).toBeNull();
  });

  it("keeps one follow-up under the status and leaves capture notes off the row", () => {
    const recovery = {
      metadataAvailable: true,
      queue: {
        state: "superseded" as const,
        status: "error" as const,
        attemptCount: 4,
        scheduledAt: null,
      },
      publication: null,
      sourceRecoveryRequired: false,
      retryCheckpointAvailable: false,
      activity: { state: "unknown" as const, observedAt: now, thresholdMs: 900_000 },
      worker: {
        state: "unobserved" as const,
        deadlineAt: null,
        dispatchedAt: null,
        executionStartedAt: null,
      },
    };
    const incomplete = { ...run.transcript, captureEnded: false, captureInterrupted: true };
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          state: {
            kind: "ready",
            page: {
              runs: [
                {
                  ...run,
                  id: "d0000000-0000-4000-8000-000000000011",
                  status: "canceled",
                  stageOrdinal: 4,
                  transcript: incomplete,
                },
                {
                  ...run,
                  id: "d0000000-0000-4000-8000-000000000012",
                  status: "error",
                  stageOrdinal: 3,
                  newerRunId: RUN_ID,
                  failure: parseRunFailure(
                    '{"version":1,"code":"unknown","category":"unknown","text":"secret"}',
                  ),
                  transcript: incomplete,
                  recovery,
                },
                {
                  ...run,
                  id: "d0000000-0000-4000-8000-000000000013",
                  status: "error",
                  interrupted: true,
                  stageOrdinal: 1,
                  failure: parseRunFailure(
                    '{"version":1,"code":"timeout","category":"timeout","text":"secret"}',
                  ),
                  transcript: incomplete,
                  recovery: { ...recovery, sourceRecoveryRequired: true },
                },
              ],
              nextCursor: null,
            },
          },
        }}
      />,
    );

    expect(screen.getByText("Run error")).toHaveClass("text-foreground");
    const superseded = screen.getByText("Newer attempt exists");
    expect(superseded).not.toHaveClass("text-warning");
    expect(screen.getByText("Source recovery needed")).toHaveClass("text-warning");
    expect(screen.queryByText("Timeout")).not.toBeInTheDocument();
    expect(screen.queryByText("Capture incomplete")).not.toBeInTheDocument();
    expect(screen.queryByText("Capture interrupted")).not.toBeInTheDocument();
    // The run link leads the row; its status and one follow-up sit in the next cell together.
    const failed = screen.getByText("Run error").closest("td");
    expect(failed?.textContent).toMatch(/^Failed.*Run error/);
  });

  it("collapses each row to two phone lines that open the run from anywhere on the row", () => {
    const queued: WorkspaceRunCatalogItem = {
      ...run,
      id: "d0000000-0000-4000-8000-000000000031",
      status: "queued",
      stageOrdinal: 1,
      startedAt: null,
      finishedAt: null,
    };
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          factoryNames: { [run.factoryId]: "Release lab" },
          state: { kind: "ready", page: { runs: [run, queued], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByText("Every agent attempt, one row each.", { exact: false })).toHaveClass(
      "max-md:hidden",
    );
    expect(screen.getByText("One row per attempt, newest first.", { exact: false })).toHaveClass(
      "max-md:hidden",
    );
    const title = screen.getByRole("link", {
      name: "Improve sign-in reliability — Build, attempt 2",
    });
    const row = title.closest("tr")!;
    expect(row).toHaveClass("max-md:relative", "max-md:grid");
    // The title stretches over the row and sits on the first line beside the age.
    expect(title).toHaveClass("max-md:after:absolute", "max-md:after:inset-0", "max-md:truncate");
    expect(title.closest("td")).toHaveClass("max-md:contents");
    // The session link would sit under the row's link, so a phone shows the number as text.
    const sessionLink = within(row).getByRole("link", { name: "Session #42" });
    expect(sessionLink).toHaveClass("max-md:hidden");
    expect(sessionLink.nextElementSibling).toHaveClass("md:hidden");
    expect(sessionLink.nextElementSibling).toHaveTextContent("#42");
    expect(within(row).getByText("Release lab").parentElement).toHaveClass("max-md:hidden");
    // Harness, model and cost are run-page facts on a phone; duration and age stay.
    const cells = within(row).getAllByRole("cell");
    expect(cells.map((cell) => cell.className.includes("max-md:hidden"))).toEqual([
      false,
      false,
      true,
      false,
      true,
      false,
    ]);
    expect(within(row).getByText("3m 00s").closest("td")).toHaveClass("max-md:row-start-2");
    // A queued row says "queued" once: its status. Duration and the absolute start step aside.
    const queuedRow = screen
      .getByRole("link", { name: "Improve sign-in reliability — Build, attempt 1" })
      .closest("tr")!;
    const queuedCells = within(queuedRow).getAllByRole("cell");
    expect(queuedCells[3]).toHaveClass("max-md:hidden");
    expect(within(queuedCells[3]!).getByText("not started")).toBeTruthy();
    expect(within(queuedCells[5]!).getByText("not started")).toHaveClass("max-md:hidden");
    expect(within(queuedCells[5]!).getByText("queued", { exact: false })).toHaveClass(
      "max-md:hidden",
    );
  });

  it("shows a useful first-run empty state and a sessions return", () => {
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          state: { kind: "ready", page: { runs: [], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByRole("heading", { name: "No runs on the board yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "View sessions" }).getAttribute("href")).toBe(
      "/w/acme/sessions",
    );
  });

  it("offers a safe restart for an invalid cursor without silently dropping filters", () => {
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: { cursor: "invalid", status: "error" },
          state: { kind: "invalid-cursor" },
        }}
      />,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View latest runs" }).getAttribute("href")).toBe(
      "/w/acme/runs?status=error",
    );
  });

  it("refreshes failed reads and does not present an error as an empty catalog", () => {
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          state: { kind: "error" },
        }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Runs couldn’t load" })).toBeTruthy();
    expect(screen.queryByText("No runs yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocked.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("Runs list state", () => {
  it("accepts legacy blank filter parameters but rejects malformed or repeated filters", () => {
    expect(parseRunsListQuery({ provider: "", status: "error", limit: "20" })).toMatchObject({
      success: true,
      data: { status: "error", limit: 20 },
    });
    expect(parseRunsListQuery({ status: "started" }).data).toEqual({ status: "running" });
    expect(parseRunsListQuery({ status: ["error", "success"] }).success).toBe(false);
    expect(parseRunsListQuery({ sessionId: "not-a-session" }).success).toBe(false);
    expect(parseRunsListQuery({ limit: "1000" }).success).toBe(false);
    expect(parseRunsListQuery({ agentId: SESSION_ID }).success).toBe(false);
    expect(runListReturn("acme", "next=https://elsewhere.test")).toBeUndefined();
    expect(runListReturn("acme", "factory=all&factory=elsewhere")).toBeUndefined();
  });

  it("keeps opaque cursors unchanged across navigable URLs", () => {
    const cursor = "abc_def-123";
    expect(runsListPageHref("acme", { provider: "cursor", limit: 20 }, cursor)).toBe(
      `/w/acme/runs?provider=cursor&limit=20&cursor=${cursor}`,
    );
  });

  it("keeps a single row follow-up and prefers an action over a newer attempt", () => {
    const superseded = {
      ...run,
      status: "error" as const,
      newerRunId: RUN_ID,
      failure: parseRunFailure(
        '{"version":1,"code":"unknown","category":"unknown","text":"secret"}',
      ),
      recovery: {
        metadataAvailable: true,
        queue: {
          state: "superseded" as const,
          status: "error" as const,
          attemptCount: 2,
          scheduledAt: null,
        },
        publication: null,
        sourceRecoveryRequired: false,
        retryCheckpointAvailable: false,
        activity: { state: "unknown" as const, observedAt: now, thresholdMs: 900_000 },
        worker: {
          state: "unobserved" as const,
          deadlineAt: null,
          dispatchedAt: null,
          executionStartedAt: null,
        },
      },
    };
    expect(runCatalogRowDetail(superseded)).toMatchObject({
      cause: "Run error",
      causeText: "Wallie recorded an execution error but could not classify its cause.",
      action: null,
      superseded: true,
    });
    expect(
      runCatalogRowDetail({
        ...superseded,
        interrupted: true,
        failure: parseRunFailure(
          '{"version":1,"code":"timeout","category":"timeout","text":"secret"}',
        ),
        recovery: { ...superseded.recovery, sourceRecoveryRequired: true },
      }),
    ).toMatchObject({
      cause: null,
      causeText: null,
      action: "Source recovery needed",
      superseded: false,
    });
    expect(runCatalogRowDetail(run)).toEqual({
      cause: null,
      causeText: null,
      action: null,
      retryAt: null,
      superseded: false,
    });
  });

  it("distinguishes measured zero, estimates and unavailable cost", () => {
    expect(runCatalogCostCell(run)).toEqual({ value: "unavailable", note: null, known: false });
    expect(
      runCatalogCostCell({
        ...run,
        usage: { ...run.usage, totalCostUsd: 0, costProvenance: "measured" },
      }),
    ).toEqual({ value: "$0.00", note: "measured", known: true });
    expect(
      runCatalogCostCell({
        ...run,
        usage: { ...run.usage, totalCostUsd: 0.25, costProvenance: "estimated", finalized: false },
      }),
    ).toEqual({ value: "$0.25", note: "estimated · not final", known: true });
    expect(runCatalogCostCell({ ...run, status: "running", finishedAt: null }).value).toBe(
      "not reported yet",
    );
    expect(runCatalogCostCell({ ...run, status: "queued", startedAt: null }).value).toBe(
      "not started",
    );
  });

  it("measures duration from start to finish, or to now while active", () => {
    expect(runDurationLabel(run, now)).toBe("3m 00s");
    expect(runDurationLabel({ ...run, status: "queued", startedAt: null }, now)).toBe(
      "not started",
    );
    expect(runDurationLabel({ ...run, status: "running", finishedAt: null }, now)).toBe("5m");
    expect(runDurationLabel({ ...run, status: "error", finishedAt: null }, now)).toBe(
      "unavailable",
    );
  });
});

const staleRecovery = {
  metadataAvailable: true,
  queue: {
    state: "current" as const,
    status: "running" as const,
    attemptCount: 1,
    scheduledAt: null,
  },
  publication: null,
  sourceRecoveryRequired: false,
  retryCheckpointAvailable: false,
  activity: {
    state: "stale" as const,
    observedAt: "2026-11-14T20:40:00.000Z",
    thresholdMs: 900_000,
  },
  worker: {
    state: "execution_started" as const,
    deadlineAt: null,
    dispatchedAt: null,
    executionStartedAt: null,
  },
};
const active = (changes: Partial<WorkspaceRunCatalogItem>): WorkspaceRunCatalogItem => ({
  ...run,
  status: "running",
  finishedAt: null,
  recovery: { ...staleRecovery, activity: { ...staleRecovery.activity, state: "recent" } },
  ...changes,
});

describe("Runs in flight", () => {
  const quiet = active({
    id: "d0000000-0000-4000-8000-000000000021",
    sessionNumber: 7,
    sessionTitle: "Quiet migration",
    sessionRunHref: "/w/acme/sessions/7#wallie-run-quiet",
    startedAt: "2026-11-14T20:20:00.000Z",
    recovery: staleRecovery,
  });
  const busy = active({ id: "d0000000-0000-4000-8000-000000000022", sessionTitle: "Busy build" });
  const starting = active({
    id: "d0000000-0000-4000-8000-000000000023",
    status: "started",
    sessionTitle: "Fresh plan",
  });
  const waiting = active({
    id: "d0000000-0000-4000-8000-000000000024",
    status: "queued",
    startedAt: null,
    createdAt: "2026-11-14T20:57:00.000Z",
    sessionTitle: "Waiting verify",
  });
  const complete = { queued: false, started: false, running: false };

  it("uses quarter-hour ticks and stacks metadata under a long linked title", () => {
    const title =
      "Preserve the selected date range and report filters when navigating between pages";
    render(
      <RunsList
        initialNow="2026-11-14T21:06:00.000Z"
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: {
            kind: "ready",
            runs: [{ ...busy, sessionTitle: title }],
            truncated: complete,
          },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    const timeline = within(
      screen.getByRole("group", { name: "Runs in flight over the last 60 minutes" }),
    );
    const link = timeline.getByRole("link", { name: title });
    expect(link).not.toHaveAttribute("title");
    expect(link).toHaveClass("block", "truncate");
    expect(link.nextElementSibling).toHaveTextContent(/#\d+ · .+ · attempt 2 · Codex/);
    expect(link.nextElementSibling).toHaveClass("block", "truncate");
    for (const label of ["20:15", "20:30", "20:45", "21:06 now"]) {
      expect(timeline.getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(timeline.queryByText("20:20", { exact: true })).not.toBeInTheDocument();
  });

  it("reports the longest queued wait from a complete queued read", () => {
    const older = active({
      id: "d0000000-0000-4000-8000-000000000025",
      status: "queued",
      startedAt: null,
      createdAt: "2026-11-14T20:00:00.000Z",
      sessionTitle: "Older verify",
    });
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [waiting, older], truncated: complete },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    const tiles = within(screen.getByRole("list", { name: "In flight now" }));
    expect(tiles.getByRole("link", { name: /Queued/ })).toHaveTextContent("Oldest has waited 1h");
  });

  it("counts what is unfinished and marks a count that hit its read limit", () => {
    expect(summarizeRunsInFlight([quiet, busy, starting, waiting], complete)).toEqual({
      running: 3,
      queued: 1,
      quiet: 1,
      unassessed: 0,
      runningTruncated: false,
      queuedTruncated: false,
    });
    expect(summarizeRunsInFlight([waiting], { ...complete, started: true }).runningTruncated).toBe(
      true,
    );
    expect(orderRunsInFlight([waiting, busy, quiet], now).map((item) => item.id)).toEqual([
      quiet.id,
      busy.id,
      waiting.id,
    ]);
  });

  it("leads with the quiet run and its session, and links tiles to the table filters", () => {
    render(
      <RunsList
        factoryQuery={FACTORY_ID}
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: { provider: "codex" },
          inFlight: {
            kind: "ready",
            runs: [quiet, busy, starting, waiting],
            truncated: { ...complete, queued: true },
          },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "1 running run has saved no activity for longer than the 15m stall limit.",
      }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Open session #7" })).toHaveAttribute(
      "href",
      quiet.sessionRunHref,
    );
    const tiles = within(screen.getByRole("list", { name: "In flight now" }));
    const running = tiles.getByRole("link", { name: /Running/ });
    expect(
      Object.fromEntries(new URL(running.getAttribute("href")!, "http://x").searchParams),
    ).toEqual({
      provider: "codex",
      status: "running",
      factory: FACTORY_ID,
    });
    // The queued read hit its limit, so the count is a lower bound and the oldest is unknown.
    const queued = tiles.getByRole("link", { name: /Queued/ });
    expect(queued).toHaveTextContent("1+");
    expect(queued).not.toHaveTextContent("Oldest");
    expect(tiles.getByText("Quiet for 20m, limit is 15m")).toBeVisible();
    const timeline = within(
      screen.getByRole("group", { name: "Runs in flight over the last 60 minutes" }),
    );
    expect(timeline.getByRole("link", { name: "Quiet migration" })).toBeVisible();
    expect(timeline.getByText("40m, quiet 20m")).toBeVisible();
    expect(timeline.getByText("Queued 3m")).toBeVisible();
    // Below md the quiet verdict stays, without its supporting sentence; the timeline does not.
    const verdict = screen
      .getByRole("heading", {
        name: "1 running run has saved no activity for longer than the 15m stall limit.",
      })
      .closest("section")!;
    expect(verdict).not.toHaveClass("max-md:hidden");
    expect(within(verdict).getByText(/Quiet alone does not confirm/)).toHaveClass("max-md:hidden");
    expect(screen.getByRole("region", { name: "In flight now" })).toHaveClass("max-md:hidden");
    // The phone keeps the counts, each opening its status filter in the same scope.
    const counts = screen.getByText("In flight:").parentElement!;
    expect(counts).toHaveClass("md:hidden");
    const phoneRunning = within(counts).getByRole("link", { name: "3 running" });
    expect(
      Object.fromEntries(new URL(phoneRunning.getAttribute("href")!, "http://x").searchParams),
    ).toEqual({ provider: "codex", status: "running", factory: FACTORY_ID });
    expect(within(counts).getByRole("link", { name: "1+ queued" })).toBeTruthy();
  });

  it("names the quiet run's own stall limit when factories set different ones", () => {
    const longer = active({
      id: "d0000000-0000-4000-8000-000000000026",
      sessionTitle: "Long build",
      recovery: {
        ...staleRecovery,
        activity: { ...staleRecovery.activity, state: "recent", thresholdMs: 1_800_000 },
      },
    });
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [longer, quiet], truncated: complete },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "1 running run has saved no activity for longer than the 15m stall limit.",
      }),
    ).toBeVisible();
    expect(screen.getByText("Quiet for 20m, limit is 15m")).toBeVisible();
    // No single limit describes every run in the section.
    expect(screen.queryByText(/30m/)).toBeNull();
  });

  it("names no limit for a partly read list whose quiet runs have different ones", () => {
    const longer = active({
      id: "d0000000-0000-4000-8000-000000000027",
      sessionTitle: "Long build",
      recovery: {
        ...staleRecovery,
        activity: { ...staleRecovery.activity, thresholdMs: 1_800_000 },
      },
    });
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: {
            kind: "ready",
            runs: [longer, quiet],
            truncated: { ...complete, running: true },
          },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(screen.queryByText(/limit is/i)).toBeNull();
  });

  it("names no limit when a started and a running run are quiet past different ones", () => {
    const started = active({
      id: "d0000000-0000-4000-8000-000000000029",
      sessionTitle: "Started with a short limit",
      status: "started",
      recovery: {
        ...staleRecovery,
        activity: { ...staleRecovery.activity, thresholdMs: 60_000 },
      },
    });
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [quiet, started], truncated: complete },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByText(/longer than the stall limit/i)).toBeTruthy();
  });

  it("names no shared limit while the limit of a running run is unknown", () => {
    const unread = active({
      id: "d0000000-0000-4000-8000-000000000028",
      sessionTitle: "Unread definition",
      recovery: {
        ...staleRecovery,
        activity: { ...staleRecovery.activity, state: "unknown", thresholdMs: null },
      },
    });
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [busy, unread], truncated: complete },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(screen.queryByText(/limit is/i)).toBeNull();
  });

  it("says nothing is quiet, or that the summary failed, without inventing counts", () => {
    const view = render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [busy], truncated: complete },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    const calm = screen.getByRole("heading", {
      name: "1 running and 0 queued; none has gone quiet.",
    });
    expect(calm).toBeVisible();
    // Only a quiet run earns a verdict on a phone.
    expect(calm.closest("section")).toHaveClass("max-md:hidden");
    view.unmount();
    // A running read that hit its limit cannot rule out a quiet run it did not load.
    const partial = render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [busy], truncated: { ...complete, running: true } },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "1+ running and 0 queued; none of the loaded running runs has gone quiet.",
      }),
    ).toBeVisible();
    expect(screen.queryByText(/none has gone quiet/)).toBeNull();
    partial.unmount();
    // A run whose activity could not be read is neither quiet nor cleared.
    const unread = active({
      id: "d0000000-0000-4000-8000-000000000026",
      recovery: { ...staleRecovery, activity: { ...staleRecovery.activity, state: "unknown" } },
    });
    expect(summarizeRunsInFlight([busy, unread], complete).unassessed).toBe(1);
    const unknown = render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "ready", runs: [busy, unread], truncated: complete },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "2 running and 0 queued; activity could not be checked for 1 running run.",
      }),
    ).toBeVisible();
    expect(screen.queryByText(/none has gone quiet/)).toBeNull();
    unknown.unmount();
    render(
      <RunsList
        initialNow={now}
        data={{
          workspaceId: WORKSPACE_ID,
          workspaceSlug: "acme",
          query: {},
          inFlight: { kind: "error" },
          state: { kind: "ready", page: { runs: [run], nextCursor: null } },
        }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("In-flight runs couldn’t load.");
    expect(screen.getByText(/In-flight counts couldn’t load/)).toHaveClass("md:hidden");
    expect(screen.queryByRole("list", { name: "In flight now" })).toBeNull();
    expect(screen.getByRole("table", { name: "Runs" })).toBeVisible();
  });
});
