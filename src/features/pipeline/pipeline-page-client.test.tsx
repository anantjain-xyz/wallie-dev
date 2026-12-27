// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense, Profiler, type ProfilerOnRenderCallback } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => {
  const refresh = vi.fn();
  return {
    cardLinkRenders: new Map<string, number>(),
    laneStatusRenders: [] as string[],
    suspendCard: null as Promise<void> | null,
    suspendLaneStatusRender: null as Promise<void> | null,
    suspendedRenders: 0,
    createSupabaseBrowserClient: vi.fn(),
    refresh,
    router: { refresh, replace: vi.fn() },
  };
});

vi.mock("@/components/ui/status", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/status")>();
  return {
    ...actual,
    sessionPhaseStatusValue: (status: Parameters<typeof actual.sessionPhaseStatusValue>[0]) => {
      if (mocked.suspendLaneStatusRender) {
        mocked.suspendedRenders += 1;
        throw mocked.suspendLaneStatusRender;
      }
      mocked.laneStatusRenders.push(status);
      return actual.sessionPhaseStatusValue(status);
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => mocked.router,
  useSearchParams: () => null,
}));

vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: mocked.createSupabaseBrowserClient,
}));

vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    client: { removeChannel: (channel: unknown) => void },
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => client.removeChannel(channel);
  },
}));

vi.mock("@/features/sessions/components/session-detail-link", () => ({
  SessionDetailLink: ({
    "aria-label": ariaLabel,
    children,
    className,
    href,
  }: {
    "aria-label": string;
    children?: React.ReactNode;
    className?: string;
    href: string;
  }) => {
    if (ariaLabel.includes("Snapshot title") && mocked.suspendCard) {
      mocked.suspendedRenders += 1;
      throw mocked.suspendCard;
    }
    mocked.cardLinkRenders.set(ariaLabel, (mocked.cardLinkRenders.get(ariaLabel) ?? 0) + 1);
    return (
      <a aria-label={ariaLabel} className={className} href={href}>
        {children}
      </a>
    );
  },
  SessionDetailLinkPrefetchBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/features/sessions/components/sessions-zero-state", () => ({
  SessionsZeroState: ({
    variant,
    onboarding,
  }: {
    variant?: string;
    onboarding?: { status: string } | null;
  }) => (
    <p data-zero-state-variant={variant} data-onboarding-status={onboarding?.status}>
      No sessions
    </p>
  ),
}));

import {
  formatLaneStateSummary,
  laneReviewCount,
  pipelineDashboardCardStatus,
  PipelinePageClient,
} from "@/features/pipeline/pipeline-page-client";
import { formatUtcTimestamp } from "@/components/shared/time-display";
import { encodePipelineDashboardCursor } from "@/features/pipeline/cursor";
import type { PipelineDashboardCard, PipelineDashboardData } from "@/features/pipeline/types";
import { SupabasePublicConfigProvider } from "@/lib/supabase/public-config-provider";

import { RealtimeRecoveryProvider } from "@/features/wallie/realtime-recovery-context";

import { OverlayProvider } from "@/components/ui/overlay-provider";

function render(ui: React.ReactNode) {
  return testingRender(ui, { wrapper: OverlayProvider });
}

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const PIPELINE_ID = "10000000-0000-4000-8000-000000000001";
const PLAN_STAGE_ID = "20000000-0000-4000-8000-000000000001";
const BUILD_STAGE_ID = "30000000-0000-4000-8000-000000000001";
const REVIEW_STAGE_ID = "50000000-0000-4000-8000-000000000001";

type RealtimePayload = { eventType: string; new: unknown; old?: unknown };

function card(
  number: number,
  stageId: string,
  overrides: Partial<PipelineDashboardCard> = {},
): PipelineDashboardCard {
  const updatedAt = new Date(Date.UTC(2026, 6, 17) + number * 1_000).toISOString();
  return {
    createdAt: updatedAt,
    currentStageId: stageId,
    id: `40000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    latestRunId: null,
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number,
    phaseStatus: "in_progress",
    pipelineId: PIPELINE_ID,
    pullRequests: [],
    rejectionCount: 0,
    title: `Session ${number}`,
    updatedAt,
    workspaceId: WORKSPACE_ID,
    ...overrides,
  };
}

function initialData(
  planCards = [card(1, PLAN_STAGE_ID)],
  buildCards = [card(3, BUILD_STAGE_ID)],
): PipelineDashboardData {
  return {
    hasAnySession: planCards.length > 0 || buildCards.length > 0,
    lanes: [
      {
        cards: planCards,
        cursor: "opaque-plan-cursor",
        description: "Plan the work.",
        id: PLAN_STAGE_ID,
        name: "Plan",
        pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
        position: 1,
        slug: "plan",
        totalCount: Math.max(2, planCards.length),
      },
      {
        cards: buildCards,
        cursor: null,
        description: "Build the work.",
        id: BUILD_STAGE_ID,
        name: "Build",
        pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
        position: 2,
        slug: "build",
        totalCount: buildCards.length,
      },
    ],
    onboarding: null,
    workspace: { id: WORKSPACE_ID, name: "Wallie", slug: "wallie" },
  };
}

function sessionRow(session: PipelineDashboardCard) {
  return {
    archived_at: null,
    created_at: session.createdAt,
    creator_member_id: null,
    current_artifact_version: 1,
    current_stage_id: session.currentStageId,
    github_repository_id: null,
    id: session.id,
    linear_issue_id: session.linearIssueId,
    linear_issue_url: session.linearIssueUrl,
    number: session.number,
    phase_status: session.phaseStatus,
    pipeline_id: session.pipelineId,
    prompt_md: "",
    rejection_count: session.rejectionCount,
    search_document: null,
    search_text: null,
    title: session.title,
    updated_at: session.updatedAt,
    workspace_id: session.workspaceId,
  };
}

function installSupabaseMock() {
  let agentRunsHandler: ((payload: RealtimePayload) => void) | undefined;
  let pullRequestsHandler: ((payload: RealtimePayload) => void) | undefined;
  let sessionsHandler: ((payload: RealtimePayload) => void) | undefined;
  const channel = {
    on: vi.fn(),
    subscribe: vi.fn(),
  };
  channel.on.mockImplementation(
    (_event: string, filter: { table: string }, handler: (payload: RealtimePayload) => void) => {
      if (filter.table === "sessions") sessionsHandler = handler;
      if (filter.table === "agent_runs") agentRunsHandler = handler;
      if (filter.table === "session_pull_requests") pullRequestsHandler = handler;
      return channel;
    },
  );
  channel.subscribe.mockReturnValue(channel);
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    not: vi.fn(),
    order: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.not.mockReturnValue(query);
  mocked.createSupabaseBrowserClient.mockReturnValue({
    from: vi.fn(() => query),
    channel: () => channel,
    removeChannel: vi.fn(),
  });

  return {
    query,
    getPullRequestsHandler: () => pullRequestsHandler,
    getStatusHandler: () => channel.subscribe.mock.calls[0]?.[0] as (status: string) => void,
    getAgentRunsHandler: () => agentRunsHandler,
    getSessionsHandler: () => sessionsHandler,
  };
}

function snapshotResponse(data: PipelineDashboardData) {
  return new Response(
    JSON.stringify({
      lanes: data.lanes,
      hasAnySession: data.hasAnySession,
      onboarding: data.onboarding,
      overviewFactories: data.overviewFactories,
    }),
    {
      status: 200,
    },
  );
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("pipeline filter helpers", () => {
  it("summarizes lane status with shared grammar labels", () => {
    expect(
      formatLaneStateSummary([
        card(1, PLAN_STAGE_ID, { phaseStatus: "awaiting_review" }),
        card(2, PLAN_STAGE_ID, { phaseStatus: "awaiting_review" }),
        card(3, PLAN_STAGE_ID, { phaseStatus: "in_progress" }),
      ]),
    ).toBe("2 awaiting review · 1 in progress");
    expect(
      formatLaneStateSummary([card(1, PLAN_STAGE_ID, { phaseStatus: "awaiting_review" })], {
        isPartial: true,
      }),
    ).toBe("Loaded: 1 awaiting review");
  });

  it("counts loaded reviews for the stage strip, as a lower bound while more pages remain", () => {
    const review = (number: number) =>
      card(number, PLAN_STAGE_ID, { phaseStatus: "awaiting_review" });
    const running = card(9, PLAN_STAGE_ID);

    expect(laneReviewCount([review(1), review(2), running], false)).toEqual({
      accessibleLabel: ", 2 awaiting review",
      label: "2 to review",
    });
    // Realtime changes loaded cards without refetching unloaded ones, so never claim exactness.
    expect(laneReviewCount([review(1), running], true)).toEqual({
      accessibleLabel: ", 1 or more awaiting review",
      label: "1+ to review",
    });
    expect(laneReviewCount([running], false)).toEqual({
      accessibleLabel: "",
      label: "None to review",
    });
    expect(laneReviewCount([running], true).label).toBeNull();
    expect(laneReviewCount([], false).label).toBe("None to review");
  });

  it("treats a rejected session whose latest run errored as failed", () => {
    const failed = card(4, BUILD_STAGE_ID, {
      latestRunId: "run-4",
      latestRunStatus: "error",
      phaseStatus: "rejected",
    });

    expect(pipelineDashboardCardStatus(failed)).toBe("failed");
    expect(formatLaneStateSummary([failed])).toBe("1 failed");
  });

  it("treats a rejected session with an active rerun as in progress", () => {
    const retrying = card(4, BUILD_STAGE_ID, {
      latestRunId: "run-5",
      latestRunStatus: "queued",
      phaseStatus: "rejected",
    });

    expect(pipelineDashboardCardStatus(retrying)).toBe("in_progress");
    expect(formatLaneStateSummary([retrying])).toBe("1 in progress");
  });
});

describe("PipelinePageClient", () => {
  afterEach(() => {
    cleanup();
    mocked.cardLinkRenders.clear();
    mocked.laneStatusRenders.length = 0;
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    mocked.refresh.mockReset();
    mocked.suspendCard = null;
    mocked.suspendLaneStatusRender = null;
  });

  it("creates its realtime client with server-provided public configuration", async () => {
    installSupabaseMock();
    const config = {
      publishableKey: "runtime-public-key",
      url: "https://runtime.supabase.co",
    };

    render(
      <SupabasePublicConfigProvider value={config}>
        <PipelinePageClient initialData={initialData()} />
      </SupabasePublicConfigProvider>,
    );

    await waitFor(() => expect(mocked.createSupabaseBrowserClient).toHaveBeenCalledWith(config));
  });

  it("does not require public configuration when realtime is disabled", () => {
    render(<PipelinePageClient enableRealtime={false} initialData={initialData()} />);

    expect(mocked.createSupabaseBrowserClient).not.toHaveBeenCalled();
    expect(screen.getByText("Session 1")).toBeTruthy();
  });

  it("does not initialize realtime after the page unmounts during the SDK load", async () => {
    installSupabaseMock();
    const view = render(<PipelinePageClient initialData={initialData()} />);
    expect(screen.getByText("Session 1")).toBeTruthy();
    expect(mocked.createSupabaseBrowserClient).not.toHaveBeenCalled();

    view.unmount();
    await act(async () => vi.dynamicImportSettled());

    expect(mocked.createSupabaseBrowserClient).not.toHaveBeenCalled();
  });

  it("recovers and retries when the lazy realtime client fails to initialize", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    mocked.createSupabaseBrowserClient.mockImplementationOnce(() => {
      throw new Error("Temporary SDK initialization failure");
    });
    const fetchMock = vi.fn().mockImplementation(async () => snapshotResponse(initialData()));
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => vi.dynamicImportSettled());
    expect(supabase.getSessionsHandler()).toBeUndefined();

    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => vi.dynamicImportSettled());
    expect(mocked.createSupabaseBrowserClient).toHaveBeenCalledTimes(2);
    expect(supabase.getSessionsHandler()).toBeDefined();
  });

  it("catches changes between the server snapshot and the first subscription", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const recovered = initialData(
      [],
      [card(3, BUILD_STAGE_ID, { latestRunId: "run-3", latestRunStatus: "error" })],
    );
    const fetchMock = vi.fn().mockResolvedValue(snapshotResponse(recovered));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Session 1")).toBeNull();
    expect(
      view.container.querySelector(`[data-session-id="${card(3, BUILD_STAGE_ID).id}"]`)
        ?.textContent,
    ).toContain("Failed");
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("recovers session history when the first session was archived while disconnected", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const empty = initialData([], []);
    empty.lanes = empty.lanes.map((lane) => ({ ...lane, totalCount: 0, cursor: null }));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(snapshotResponse({ ...empty, hasAnySession: true })),
    );
    render(<PipelinePageClient initialData={empty} />);
    expect(screen.getByText("No sessions").getAttribute("data-zero-state-variant")).toBe(
      "first-run",
    );
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText("No sessions").getAttribute("data-zero-state-variant")).toBe(
      "archived",
    );
  });

  it("refreshes the onboarding action state after reconnecting an empty board", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const empty = initialData([], []);
    empty.lanes = [];
    empty.onboarding = { currentStep: "github", status: "in_progress" };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        snapshotResponse({
          ...empty,
          onboarding: { currentStep: "verify", status: "completed" },
        }),
      ),
    );
    render(<PipelinePageClient initialData={empty} />);
    expect(screen.getByText("No sessions").getAttribute("data-onboarding-status")).toBe(
      "in_progress",
    );
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText("No sessions").getAttribute("data-onboarding-status")).toBe(
      "completed",
    );
  });

  it.each([401, 403, 404, 409])(
    "leaves an unavailable workspace on recovery HTTP %s",
    async (status) => {
      vi.useFakeTimers();
      const supabase = installSupabaseMock();
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status }));
      vi.stubGlobal("fetch", fetchMock);
      render(<PipelinePageClient initialData={initialData()} />);
      await act(async () => {
        await vi.dynamicImportSettled();
        supabase.getStatusHandler()("SUBSCRIBED");
      });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(mocked.router.replace).toHaveBeenCalledWith(
        status === 401 ? "/login?next=%2Fw%2Fwallie" : "/",
      );
      expect(screen.queryByText("Session 1")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([200, 403])(
    "ignores a previous workspace recovery HTTP %s after navigation",
    async (status) => {
      vi.useFakeTimers();
      const supabase = installSupabaseMock();
      const pending = deferredResponse();
      vi.stubGlobal("fetch", vi.fn().mockReturnValue(pending.promise));
      const page = (data: PipelineDashboardData) => (
        <RealtimeRecoveryProvider>
          <PipelinePageClient initialData={data} />
        </RealtimeRecoveryProvider>
      );
      const view = render(page(initialData()));
      await act(async () => {
        await vi.dynamicImportSettled();
        supabase.getStatusHandler()("SUBSCRIBED");
      });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      const next = initialData([card(8, PLAN_STAGE_ID, { title: "Workspace B session" })], []);
      next.workspace = { id: "workspace-b", slug: "workspace-b", name: "Workspace B" };
      view.rerender(page(next));
      await act(async () =>
        pending.resolve(
          status === 200
            ? snapshotResponse(
                initialData([card(9, PLAN_STAGE_ID, { title: "Late workspace A" })], []),
              )
            : new Response(null, { status }),
        ),
      );
      expect(screen.getByText("Workspace B session")).toBeTruthy();
      expect(screen.queryByText("Late workspace A")).toBeNull();
      expect(mocked.router.replace).not.toHaveBeenCalled();
    },
  );

  it.each([401, 403, 404, 409])(
    "leaves the workspace when pagination loses membership with HTTP %s",
    async (status) => {
      installSupabaseMock();
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            new Response(
              JSON.stringify({ code: "workspace_unavailable", error: "Workspace not found." }),
              { status },
            ),
          ),
      );
      render(<PipelinePageClient initialData={initialData()} />);
      fireEvent.click(screen.getByRole("button", { name: /Load more Plan sessions/ }));
      await waitFor(() =>
        expect(mocked.router.replace).toHaveBeenCalledWith(
          status === 401 ? "/login?next=%2Fw%2Fwallie" : "/",
        ),
      );
      expect(screen.queryByText("Session 1")).toBeNull();
    },
  );

  it("ignores a previous workspace membership error whose body resolves after navigation", async () => {
    installSupabaseMock();
    const pending = deferredResponse();
    const json = vi.fn(() => pending.promise.then((response) => response.json()));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 404, ok: false, json }));
    const page = (data: PipelineDashboardData) => (
      <RealtimeRecoveryProvider>
        <PipelinePageClient initialData={data} />
      </RealtimeRecoveryProvider>
    );
    const view = render(page(initialData()));
    fireEvent.click(screen.getByRole("button", { name: /Load more Plan sessions/ }));
    await waitFor(() => expect(json).toHaveBeenCalled());
    const next = initialData([card(8, PLAN_STAGE_ID, { title: "Workspace B session" })], []);
    next.workspace = { id: "workspace-b", slug: "workspace-b", name: "Workspace B" };
    view.rerender(page(next));
    await act(async () =>
      pending.resolve(
        new Response(
          JSON.stringify({ code: "workspace_unavailable", error: "Workspace not found." }),
          { status: 404 },
        ),
      ),
    );
    expect(screen.getByText("Workspace B session")).toBeTruthy();
    expect(mocked.router.replace).not.toHaveBeenCalled();
  });

  it("retains board access and shows the lane error when only a paginated lane is missing", async () => {
    installSupabaseMock();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: "Pipeline lane not found." }), { status: 404 }),
        ),
    );
    render(<PipelinePageClient initialData={initialData()} />);
    fireEvent.click(screen.getByRole("button", { name: /Load more Plan sessions/ }));
    expect(await screen.findByText("Pipeline lane not found.")).toBeTruthy();
    expect(screen.getByText("Session 1")).toBeTruthy();
    expect(mocked.router.replace).not.toHaveBeenCalled();
  });

  it("aborts and ignores pagination from the previous workspace", async () => {
    installSupabaseMock();
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    const page = (data: PipelineDashboardData) => (
      <RealtimeRecoveryProvider>
        <PipelinePageClient initialData={data} />
      </RealtimeRecoveryProvider>
    );
    const view = render(page(initialData()));
    fireEvent.click(screen.getByRole("button", { name: /Load more Plan sessions/ }));
    const signal = fetchMock.mock.calls[0]![1].signal as AbortSignal;
    const next = initialData([card(8, PLAN_STAGE_ID, { title: "Workspace B session" })], []);
    next.workspace = { id: "workspace-b", slug: "workspace-b", name: "Workspace B" };
    view.rerender(page(next));
    expect(signal.aborted).toBe(true);
    await act(async () =>
      pending.resolve(
        new Response(
          JSON.stringify({
            lane: initialData([card(9, PLAN_STAGE_ID, { title: "Late workspace A" })]).lanes[0],
          }),
          { status: 200 },
        ),
      ),
    );
    expect(screen.getByText("Workspace B session")).toBeTruthy();
    expect(screen.queryByText("Late workspace A")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Load more Plan sessions/ }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("keeps fetching authoritative snapshots during a persistent subscription outage", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const fetchMock = vi.fn().mockImplementation(async () => snapshotResponse(initialData()));
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("CHANNEL_ERROR");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("applies missed changes while retaining live traffic that races recovery", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    act(() =>
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: sessionRow(card(1, PLAN_STAGE_ID, { title: "Live title" })),
      }),
    );
    await act(async () =>
      pending.resolve(snapshotResponse(initialData([card(1, PLAN_STAGE_ID)], []))),
    );
    expect(screen.getByText("Live title")).toBeTruthy();
    expect(screen.queryByText("Session 3")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    view.unmount();
    act(() => window.dispatchEvent(new Event("online")));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a card's title when a live update leaves it out", async () => {
    const supabase = installSupabaseMock();
    render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    const { title, ...row } = sessionRow(
      card(1, PLAN_STAGE_ID, { linearIssueId: "WAL-900", updatedAt: "2099-01-01T00:00:00.000Z" }),
    );
    act(() => supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: row }));
    expect(await screen.findByText(/WAL-900/)).toBeTruthy();
    expect(screen.getByText(title)).toBeTruthy();
  });

  it("keeps a title through a full lane that does not show the card", async () => {
    const supabase = installSupabaseMock();
    const fullLane = Array.from({ length: 60 }, (_, index) => card(100 + index, BUILD_STAGE_ID));
    render(<PipelinePageClient initialData={initialData(undefined, fullLane)} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    const send = (stageId: string, updatedAt: string) => {
      const row = { ...sessionRow(card(1, stageId, { updatedAt })), title: undefined };
      act(() => supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: row }));
    };
    send(BUILD_STAGE_ID, "2099-01-01T00:00:00.000Z");
    await waitFor(() => expect(screen.queryByText("Session 1")).toBeNull());
    send(PLAN_STAGE_ID, "2099-01-01T00:01:00.000Z");
    expect(await screen.findByText("Session 1")).toBeTruthy();
  });

  it.each([
    { name: "the snapshot's title", renamed: undefined, expected: "Session 4" },
    { name: "a title renamed during the read", renamed: "Renamed", expected: "Renamed" },
  ])("uses $name when an update during recovery leaves it out", async ({ renamed, expected }) => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const send = (row: object) =>
      act(() => supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: row }));
    if (renamed) {
      send(
        sessionRow(
          card(4, PLAN_STAGE_ID, { title: renamed, updatedAt: "2099-01-01T00:00:00.000Z" }),
        ),
      );
    }
    send({
      ...sessionRow(
        card(4, PLAN_STAGE_ID, { linearIssueId: "WAL-900", updatedAt: "2099-01-01T00:01:00.000Z" }),
      ),
      title: undefined,
    });
    await act(async () => pending.resolve(snapshotResponse(initialData([card(4, PLAN_STAGE_ID)]))));
    expect(screen.getByText(/WAL-900/)).toBeTruthy();
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it("retains a fetched PR when recovery first introduces its card", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    supabase.query.order.mockResolvedValue({
      data: [
        {
          id: "pr",
          pull_request_number: 42,
          pull_request_url: "https://github.com/acme/repo/pull/42",
        },
      ],
      error: null,
    });
    const pending = deferredResponse();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(pending.promise));
    render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    await act(async () =>
      supabase.getPullRequestsHandler()?.({
        eventType: "INSERT",
        new: { session_id: card(4, PLAN_STAGE_ID).id },
      }),
    );
    await act(async () => pending.resolve(snapshotResponse(initialData([card(4, PLAN_STAGE_ID)]))));
    expect(screen.getByRole("link", { name: /PR #42/ }).getAttribute("href")).toBe(
      "https://github.com/acme/repo/pull/42",
    );
  });

  it.each(["DELETE", "ARCHIVE", "MOVE", "UNARCHIVE"])(
    "reconciles off-page %s events on a healthy connection",
    async (event) => {
      vi.useFakeTimers();
      const supabase = installSupabaseMock();
      const before = initialData();
      before.lanes[0]!.totalCount = 30;
      const fetchMock = vi.fn().mockResolvedValueOnce(snapshotResponse(before));
      vi.stubGlobal("fetch", fetchMock);
      render(<PipelinePageClient initialData={before} />);
      await act(async () => {
        await vi.dynamicImportSettled();
        supabase.getStatusHandler()("SUBSCRIBED");
      });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      const corrected = initialData();
      corrected.lanes[0]!.totalCount = event === "UNARCHIVE" ? 31 : 29;
      if (event === "MOVE") {
        corrected.lanes[1]!.cards.push(card(9, BUILD_STAGE_ID));
        corrected.lanes[1]!.totalCount += 1;
      }
      if (event === "UNARCHIVE") corrected.lanes[0]!.cards.push(card(9, PLAN_STAGE_ID));
      fetchMock.mockResolvedValueOnce(snapshotResponse(corrected));
      const row = sessionRow(card(9, event === "MOVE" ? BUILD_STAGE_ID : PLAN_STAGE_ID));
      act(() =>
        supabase.getSessionsHandler()?.(
          event === "DELETE"
            ? { eventType: "DELETE", old: { id: row.id }, new: {} }
            : {
                eventType: "UPDATE",
                new: { ...row, archived_at: event === "ARCHIVE" ? "2026-07-19T00:00:00Z" : null },
              },
        ),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        screen.getByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ }).textContent,
      ).toContain(event === "UNARCHIVE" ? "of 31" : "of 29");
      if (event === "MOVE" || event === "UNARCHIVE")
        expect(screen.getByText("Session 9")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("retains live events while a recovered board render is suspended", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    let resume!: () => void;
    mocked.suspendedRenders = 0;
    mocked.suspendCard = new Promise<void>((resolve) => {
      resume = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          snapshotResponse(initialData([card(1, PLAN_STAGE_ID, { title: "Snapshot title" })])),
        ),
    );
    render(
      <Suspense fallback={<p>Waiting for board</p>}>
        <PipelinePageClient initialData={initialData()} />
      </Suspense>,
    );
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(mocked.suspendedRenders).toBeGreaterThan(0);
    expect(
      (
        screen.getByRole("button", {
          name: /^Load(?:ing)? more Plan sessions$/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    act(() =>
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: sessionRow(card(1, PLAN_STAGE_ID, { title: "Live after snapshot" })),
      }),
    );
    await act(async () => {
      mocked.suspendCard = null;
      resume();
    });
    expect(screen.getByText("Live after snapshot")).toBeTruthy();
    expect(screen.queryByText("Snapshot title")).toBeNull();
  });

  it("disables pagination until the authoritative recovery request settles", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    const button = screen.getByRole("button", {
      name: /^Load(?:ing)? more Plan sessions$/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    act(() => button.click());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(snapshotResponse(initialData())));
    expect(button.disabled).toBe(false);
  });

  it.each(["DELETE", "MOVE"])(
    "does not resurrect a session changed by %s during pagination",
    async (event) => {
      vi.useFakeTimers();
      const supabase = installSupabaseMock();
      const pending = deferredResponse();
      const corrected = initialData(
        [card(1, PLAN_STAGE_ID)],
        event === "MOVE" ? [card(2, BUILD_STAGE_ID)] : [],
      );
      const fetchMock = vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(snapshotResponse(corrected));
      vi.stubGlobal("fetch", fetchMock);
      render(<PipelinePageClient initialData={initialData()} />);
      await act(async () => vi.dynamicImportSettled());
      act(() => screen.getByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ }).click());
      act(() =>
        supabase.getSessionsHandler()?.(
          event === "DELETE"
            ? { eventType: "DELETE", old: { id: card(2, PLAN_STAGE_ID).id }, new: {} }
            : { eventType: "UPDATE", new: sessionRow(card(2, BUILD_STAGE_ID)) },
        ),
      );
      await act(async () =>
        pending.resolve(
          new Response(
            JSON.stringify({
              lane: {
                ...initialData().lanes[0],
                cards: [card(2, PLAN_STAGE_ID)],
                totalCount: 2,
                cursor: null,
              },
            }),
            { status: 200 },
          ),
        ),
      );
      expect(screen.queryByText("Session 2")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      if (event === "MOVE") expect(screen.getByText("Session 2")).toBeTruthy();
      else expect(screen.queryByText("Session 2")).toBeNull();
    },
  );

  it("distinguishes an archived-only workspace from first run", () => {
    installSupabaseMock();
    const emptyLanes = initialData().lanes.map((lane) => ({
      ...lane,
      cards: [],
      cursor: null,
      totalCount: 0,
    }));

    const view = render(
      <PipelinePageClient
        enableRealtime={false}
        initialData={{ ...initialData([], []), hasAnySession: true, lanes: emptyLanes }}
      />,
    );
    expect(screen.getByText("No sessions").dataset.zeroStateVariant).toBe("archived");

    view.unmount();
    render(
      <PipelinePageClient
        enableRealtime={false}
        initialData={{ ...initialData([], []), hasAnySession: false, lanes: emptyLanes }}
      />,
    );
    expect(screen.getByText("No sessions").dataset.zeroStateVariant).toBe("first-run");
  });

  it("remembers a first session observed through realtime after it is archived", async () => {
    const supabase = installSupabaseMock();
    const emptyLanes = initialData().lanes.map((lane) => ({
      ...lane,
      cards: [],
      cursor: null,
      totalCount: 0,
    }));
    const firstSession = card(1, PLAN_STAGE_ID);

    render(
      <PipelinePageClient
        initialData={{ ...initialData([], []), hasAnySession: false, lanes: emptyLanes }}
      />,
    );
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());
    expect(screen.getByText("No sessions").dataset.zeroStateVariant).toBe("first-run");

    act(() => {
      supabase.getSessionsHandler()?.({ eventType: "INSERT", new: sessionRow(firstSession) });
    });
    expect(screen.getByText("Session 1")).toBeTruthy();

    act(() => {
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: { ...sessionRow(firstSession), archived_at: "2026-08-09T15:00:00.000Z" },
      });
    });
    expect(screen.getByText("No sessions").dataset.zeroStateVariant).toBe("archived");
  });

  it("renders one semantic card tree with adaptive board geometry and mobile stage tabs", async () => {
    installSupabaseMock();
    const view = render(<PipelinePageClient initialData={initialData()} />);

    expect(view.container.firstElementChild?.classList).toContain("flex");
    expect(view.container.firstElementChild?.classList).toContain(
      "pipeline-wide:h-[calc(100svh-var(--shell-scroll-padding)-env(safe-area-inset-bottom))]",
    );
    expect(view.container.querySelector("[data-pipeline-board]")?.getAttribute("style")).toContain(
      "--pipeline-stage-count: 2",
    );
    expect(view.container.querySelector("[data-pipeline-board]")?.className).toContain(
      "minmax(280px,1fr)",
    );
    const boardRegion = screen.getByRole("region", { name: "Pipeline board" });
    expect(boardRegion.className).toContain("min-h-0");
    expect(boardRegion.className).toContain("flex-1");
    expect(boardRegion.classList).toContain("pipeline-wide:overflow-auto");
    expect(boardRegion.classList).toContain("focus-visible:-outline-offset-2");
    expect(boardRegion.classList).not.toContain("overflow-auto");
    expect(boardRegion.className).not.toContain("max-h-");
    expect(boardRegion.getAttribute("tabindex")).toBe("0");

    expect(screen.getAllByText("Session 1")).toHaveLength(1);
    expect(screen.getAllByText("Session 3")).toHaveLength(1);
    expect(screen.getAllByRole("article")).toHaveLength(2);
    const sessionCardLink = screen.getByRole("link", { name: "Open session Session 1" });
    expect(sessionCardLink.getAttribute("href")).toBe("/w/wallie/sessions/1");
    expect(sessionCardLink.className).not.toMatch(/\bunderline\b/);
    expect(sessionCardLink.className).toContain("hover:text-accent");

    const tablist = screen.getByRole("tablist", { name: "Pipeline stage" });
    const planTab = within(tablist).getByRole("tab", { name: /Plan/ });
    const buildTab = within(tablist).getByRole("tab", { name: /Build/ });
    expect(planTab.getAttribute("tabindex")).toBe("0");
    expect(buildTab.getAttribute("tabindex")).toBe("-1");

    expect(planTab.getAttribute("aria-label")).toBe("Plan, 2 sessions");
    expect(within(planTab).queryByText("None to review")).toBeNull();
    expect(within(buildTab).getByText("None to review")).toBeTruthy();
    expect(buildTab.className).toContain("min-h-12");

    planTab.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(buildTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(buildTab);

    expect(
      screen
        .getByRole("heading", { name: "Plan" })
        .closest("section")
        ?.classList.contains("hidden"),
    ).toBe(true);
    expect(
      screen.getByRole("heading", { name: "Build" }).closest("section")?.classList.contains("flex"),
    ).toBe(true);
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });

  it("uses one named session link and keeps reference links accessible on a review card", async () => {
    installSupabaseMock();
    render(
      <PipelinePageClient
        initialData={initialData([
          card(1, PLAN_STAGE_ID, {
            phaseStatus: "awaiting_review",
            title: "Needs review",
            linearIssueId: "OP-4",
            linearIssueUrl: "https://linear.app/example/issue/OP-4",
            pullRequests: [
              {
                id: "pr-5",
                pullRequestNumber: 5,
                pullRequestUrl: "https://github.com/example/repo/pull/5",
              },
            ],
          }),
        ])}
      />,
    );

    const reviewLink = screen.getByRole("link", { name: "Review session Needs review" });
    const reviewCard = within(reviewLink.closest("article")!);
    const linearLink = reviewCard.getByRole("link", { name: "OP-4" });
    const prLink = reviewCard.getByRole("link", { name: "PR #5" });
    expect(reviewCard.getAllByRole("link")).toEqual([reviewLink, linearLink, prLink]);
    expect(reviewLink.getAttribute("href")).toBe("/w/wallie/sessions/1");
    expect(reviewLink.textContent).toBe("Needs review");
    expect(reviewCard.getByText("Awaiting review")).toBeTruthy();
    // globals.css restyles the narrow Board card through the status attribute.
    expect(
      reviewCard.getByText("Awaiting review").closest(".ui-status")?.getAttribute("data-status"),
    ).toBe("awaiting_review");
    const planTab = screen.getByRole("tab", {
      name: "Plan, 2 sessions, 1 or more awaiting review",
    });
    expect(within(planTab).getByText("1+ to review").className).toContain("text-accent");

    reviewLink.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(linearLink);
    await userEvent.tab();
    expect(document.activeElement).toBe(prLink);
  });

  it("renders and live-updates an errored latest run as Failed", async () => {
    const supabase = installSupabaseMock();
    const failedCard = card(4, BUILD_STAGE_ID, {
      latestRunId: "run-4",
      latestRunStatus: "queued",
      phaseStatus: "rejected",
      title: "Broken build",
    });
    render(<PipelinePageClient initialData={initialData([], [failedCard])} />);
    await waitFor(() => expect(supabase.getAgentRunsHandler()).toBeDefined());

    const article = screen.getByRole("article");
    expect(within(article).getByText("In progress")).toBeTruthy();
    expect(within(article).queryByText("Changes requested")).toBeNull();
    expect(screen.getByText("1 in progress")).toBeTruthy();
    act(() => {
      supabase.getAgentRunsHandler()?.({
        eventType: "UPDATE",
        new: { id: "run-4", session_id: failedCard.id, status: "error" },
      });
    });

    expect(within(article).getByText("Failed")).toBeTruthy();
    expect(within(article).queryByText("In progress")).toBeNull();
    expect(within(article).queryByText("Changes requested")).toBeNull();
    expect(screen.getByText("1 failed")).toBeTruthy();
  });

  it("shows a retried failed run as In progress instead of Changes requested", async () => {
    const supabase = installSupabaseMock();
    const failedCard = card(4, BUILD_STAGE_ID, {
      latestRunId: "run-4",
      latestRunStatus: "error",
      phaseStatus: "rejected",
      title: "Broken build",
    });
    render(<PipelinePageClient initialData={initialData([], [failedCard])} />);
    await waitFor(() => expect(supabase.getAgentRunsHandler()).toBeDefined());

    const article = screen.getByRole("article");
    expect(within(article).getByText("Failed")).toBeTruthy();
    expect(screen.getByText("1 failed")).toBeTruthy();

    act(() => {
      supabase.getAgentRunsHandler()?.({
        eventType: "INSERT",
        new: { id: "run-5", session_id: failedCard.id, status: "queued" },
      });
    });

    expect(within(article).getByText("In progress")).toBeTruthy();
    expect(within(article).queryByText("Changes requested")).toBeNull();
    expect(within(article).queryByText("Failed")).toBeNull();
    expect(screen.getByText("1 in progress")).toBeTruthy();

    act(() => {
      supabase.getAgentRunsHandler()?.({
        eventType: "UPDATE",
        new: { id: "run-5", session_id: failedCard.id, status: "running" },
      });
    });

    expect(within(article).getByText("In progress")).toBeTruthy();
    expect(within(article).queryByText("Changes requested")).toBeNull();
  });

  it("exposes Linear and pull-request destinations as interactive references", () => {
    installSupabaseMock();
    render(
      <PipelinePageClient
        initialData={initialData([
          card(1, PLAN_STAGE_ID, {
            linearIssueId: "OP-353",
            linearIssueUrl: "https://linear.app/issue/OP-353",
            pullRequests: [
              {
                id: "pr-1",
                pullRequestNumber: null,
                pullRequestUrl: "https://github.com/wallie-dev/wallie/pull/400",
              },
            ],
            title: "Linked session",
          }),
        ])}
      />,
    );

    const linearLink = screen.getByRole("link", { name: "OP-353" });
    expect(linearLink.getAttribute("href")).toBe("https://linear.app/issue/OP-353");
    expect(linearLink.getAttribute("target")).toBe("_blank");
    expect(linearLink.className).toContain("z-20");

    const prLink = screen.getByRole("link", { name: "PR" });
    expect(prLink.getAttribute("href")).toBe("https://github.com/wallie-dev/wallie/pull/400");
    expect(prLink.getAttribute("target")).toBe("_blank");
    expect(prLink.className).toContain("z-20");

    expect(linearLink.closest("p")?.className).not.toContain("z-20");
  });

  it("labels partial lane status summaries when more sessions exist than loaded", () => {
    installSupabaseMock();
    render(
      <PipelinePageClient
        initialData={initialData([
          card(1, PLAN_STAGE_ID, { phaseStatus: "awaiting_review" }),
          card(2, PLAN_STAGE_ID, { phaseStatus: "in_progress" }),
        ])}
      />,
    );

    const planLane = screen.getByRole("heading", { name: "Plan" }).closest("section")!;
    // Plan lane seeds totalCount >= 2 and keeps a cursor, so summaries are partial.
    expect(within(planLane).getByText("Loaded: 1 awaiting review · 1 in progress")).toBeTruthy();
  });

  it("keeps focus on the primary link when a review card moves and changes status", async () => {
    const supabase = installSupabaseMock();
    render(
      <PipelinePageClient
        initialData={initialData([
          card(1, PLAN_STAGE_ID, {
            phaseStatus: "awaiting_review",
            title: "Needs review",
          }),
        ])}
      />,
    );
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());

    const reviewLink = screen.getByRole("link", { name: "Review session Needs review" });
    reviewLink.focus();
    expect(document.activeElement).toBe(reviewLink);

    act(() => {
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: sessionRow(
          card(1, BUILD_STAGE_ID, {
            phaseStatus: "in_progress",
            title: "Needs review",
            updatedAt: "2026-07-18T06:00:00.000Z",
          }),
        ),
      });
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", { name: "Open session Needs review" }),
      ),
    );
    expect(screen.queryByRole("link", { name: "Review session Needs review" })).toBeNull();
  });

  it("keeps the unfiltered status control on the phone search row until Clear search appears", () => {
    installSupabaseMock();
    render(<PipelinePageClient enableRealtime={false} initialData={initialData()} />);
    const bar = screen.getByLabelText("Board filters");
    const status = screen.getByRole("combobox", { name: "Filter by status" });
    expect(bar.className).toContain("max-sm:[&>form]:basis-56");
    expect(status.className).toContain("max-sm:w-11");
    expect(status.textContent).toBe("All statuses");

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Plan" },
    });
    expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();
    expect(bar.className).not.toContain("max-sm:[&>form]:basis-56");
  });

  it("sizes the status filter to fit “Changes requested or stopped”", async () => {
    installSupabaseMock();
    render(<PipelinePageClient enableRealtime={false} initialData={initialData()} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Filter by status" }));
    expect(screen.getByRole("option", { name: "Changes requested or stopped" })).toBeTruthy();
    expect(screen.getByRole("listbox").className).toContain("w-max");
  });

  it("describes an authoritative filter miss without suggesting more unfiltered pages", async () => {
    installSupabaseMock();
    const data = initialData([
      card(1, PLAN_STAGE_ID, { phaseStatus: "in_progress", title: "Still generating" }),
    ]);
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        lanes: data.lanes.map((lane) => ({ ...lane, cards: [], cursor: null, totalCount: 0 })),
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient enableRealtime={false} initialData={data} />);

    await userEvent.click(screen.getByRole("combobox", { name: "Filter by status" }));
    await userEvent.click(screen.getByRole("option", { name: "Awaiting review" }));
    await screen.findByText("0 matching sessions");
    const planLane = screen.getByRole("heading", { name: "Plan" }).closest("section")!;
    expect(within(planLane).getByText("No matching sessions in this stage")).toBeTruthy();
    expect(
      within(planLane).queryByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ }),
    ).toBeNull();
    expect(screen.getByRole("tab", { name: "Plan, 0 matching sessions" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `/api/workspaces/${WORKSPACE_ID}/pipeline-dashboard?status=awaiting_review`,
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("shows a restored factory from the All factories filter receipt before any route refresh", async () => {
    vi.useFakeTimers();
    const platform = { id: "platform", name: "Platform" };
    const restored = { id: "restored", name: "Restored factory" };
    const data = {
      ...initialData(),
      aggregateFactories: true,
      overviewFactories: [platform],
    };
    const lane = {
      ...data.lanes[0]!,
      cards: [card(2, PLAN_STAGE_ID, { title: "Restored ticket" })],
      cursor: null,
      factory: restored,
      totalCount: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        snapshotResponse({
          ...data,
          lanes: [lane],
          overviewFactories: [platform, restored],
        }),
      ),
    );
    render(<PipelinePageClient enableRealtime={false} initialData={data} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Restored" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(1));

    const group = screen.getByRole("region", { name: restored.name });
    expect(within(group).getByText("Restored ticket")).toBeTruthy();
    expect(screen.getByText("1 matching session")).toBeTruthy();
    expect(mocked.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not let an older filter receipt rediscover a factory removed during recovery", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const factory = { id: "former", name: "Former factory" };
    const data = { ...initialData(), aggregateFactories: true, overviewFactories: [factory] };
    const pendingFilter = deferredResponse();
    const empty = { ...data, lanes: [], overviewFactories: [], hasAnySession: false };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => pendingFilter.promise)
      .mockImplementation(async () => snapshotResponse(empty));
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={data} />);
    await act(async () => vi.dynamicImportSettled());

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Former" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => supabase.getStatusHandler()("SUBSCRIBED"));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(mocked.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("region", { name: factory.name })).toBeNull();

    await act(async () =>
      pendingFilter.resolve(
        snapshotResponse({ ...data, lanes: data.lanes.map((lane) => ({ ...lane, factory })) }),
      ),
    );
    expect(screen.queryByRole("region", { name: factory.name })).toBeNull();
    expect(screen.getByText("0 matching sessions")).toBeTruthy();
    expect(mocked.refresh).toHaveBeenCalledTimes(1);
  });

  it("filters cards by search and status without duplicating card DOM", async () => {
    installSupabaseMock();
    const review = card(11, PLAN_STAGE_ID, {
      phaseStatus: "awaiting_review",
      title: "Needs review",
    });
    const generating = card(2, PLAN_STAGE_ID, {
      phaseStatus: "in_progress",
      title: "Still generating",
    });
    const changes = card(3, BUILD_STAGE_ID, { phaseStatus: "rejected", title: "Needs changes" });
    const data = initialData(
      [card(1, PLAN_STAGE_ID, { title: "First page only" }), generating],
      [changes],
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (href: string) => {
        const { searchParams } = new URL(href, "http://localhost");
        const status = searchParams.get("status");
        const query = searchParams.get("q");
        const cards =
          status === "awaiting_review"
            ? [review]
            : query && status
              ? []
              : query
                ? [changes]
                : [generating];
        return Response.json({
          lanes: data.lanes.map((lane) => {
            const matches = cards.filter((candidate) => candidate.currentStageId === lane.id);
            return { ...lane, cards: matches, cursor: null, totalCount: matches.length };
          }),
        });
      }),
    );
    render(<PipelinePageClient enableRealtime={false} initialData={data} />);

    expect(screen.queryByRole("link", { name: "Review session Needs review" })).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(3);

    await userEvent.click(screen.getByRole("combobox", { name: "Filter by status" }));
    await userEvent.click(screen.getByRole("option", { name: "Awaiting review" }));
    expect(await screen.findByRole("link", { name: "Review session Needs review" })).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Needs review")).toBeTruthy();
    expect(screen.queryByText("Still generating")).toBeNull();

    const status = screen.getByRole("combobox", { name: "Filter by status" });
    expect(status.textContent).toBe("Awaiting review");
    await userEvent.click(status);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(await screen.findByText("Still generating")).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(status.textContent).toBe("In progress");

    await userEvent.click(status);
    await userEvent.click(screen.getByRole("option", { name: "All statuses" }));
    const search = screen.getByRole("searchbox", { name: "Search Board sessions" });
    await userEvent.type(search, "changes{Enter}");
    expect(await screen.findByText("Needs changes")).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(
      screen.getByRole("tab", { name: "Build, 1 matching session" }).getAttribute("aria-selected"),
    ).toBe("true");
    await userEvent.click(status);
    await userEvent.click(screen.getByRole("option", { name: "In progress" }));
    expect(await screen.findByText("0 matching sessions")).toBeTruthy();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect((search as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("explains empty lanes with stage entry copy", () => {
    installSupabaseMock();
    render(
      <PipelinePageClient
        initialData={{
          ...initialData([], []),
          lanes: [
            {
              cards: [],
              cursor: null,
              description: "Sessions enter Plan after intake.",
              id: PLAN_STAGE_ID,
              name: "Plan",
              pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
              position: 1,
              slug: "plan",
              totalCount: 1,
            },
            {
              cards: [],
              cursor: null,
              description: "Sessions enter Build after Plan approval.",
              id: BUILD_STAGE_ID,
              name: "Build",
              pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
              position: 2,
              slug: "build",
              totalCount: 0,
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Sessions enter Build after Plan approval.")).toBeTruthy();
  });

  it("appends Load more results without refetching or replacing another lane", async () => {
    installSupabaseMock();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          lane: {
            cards: [card(2, PLAN_STAGE_ID)],
            cursor: null,
            id: PLAN_STAGE_ID,
            pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
            totalCount: 2,
          },
        }),
        { headers: { "content-type": "application/json" }, status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<PipelinePageClient initialData={initialData()} />);
    await userEvent.click(
      screen.getByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ }),
    );

    await waitFor(() => expect(screen.getByText("Session 2")).toBeTruthy());
    expect(screen.getByText("Session 1")).toBeTruthy();
    expect(screen.getByText("Session 3")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/workspaces/${WORKSPACE_ID}/pipeline-dashboard`);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      cursor: "opaque-plan-cursor",
      pipelineId: PIPELINE_ID,
      seenIds: [card(1, PLAN_STAGE_ID).id],
      stageId: PLAN_STAGE_ID,
    });
    expect(screen.queryByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ })).toBeNull();
  });

  it("starts search and publishes refreshed results while realtime events keep arriving", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const session = card(1, PLAN_STAGE_ID);
    const data = initialData([session], []);
    const lane = data.lanes[0]!;
    const firstSearch = deferredResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => firstSearch.promise)
      .mockResolvedValueOnce(
        Response.json({ lanes: [{ ...lane, cards: [{ ...session, title: "Ticket refreshed" }] }] }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={data} />);
    await act(async () => vi.dynamicImportSettled());

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Ticket" },
    });
    let status = "running";
    const emitRunChange = () =>
      act(() => {
        status = status === "running" ? "started" : "running";
        supabase.getAgentRunsHandler()!({
          eventType: "UPDATE",
          new: { id: "run-1", session_id: session.id, status },
        });
      });

    await act(async () => vi.advanceTimersByTimeAsync(150));
    emitRunChange();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    emitRunChange();
    await act(async () => vi.advanceTimersByTimeAsync(150));
    emitRunChange();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await act(async () => {
      firstSearch.resolve(
        Response.json({ lanes: [{ ...lane, cards: [{ ...session, title: "Ticket found" }] }] }),
      );
    });
    expect(screen.getByText("Ticket found")).toBeTruthy();

    await act(async () => vi.advanceTimersByTimeAsync(150));
    emitRunChange();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Ticket refreshed")).toBeTruthy();
    expect(screen.queryByText("Ticket found")).toBeNull();
  });

  it("keeps a failed filtered refresh visible but only pages from a successful retry", async () => {
    vi.useFakeTimers();
    const oldCard = card(1, PLAN_STAGE_ID, { title: "Ticket before refresh" });
    const freshCard = card(2, PLAN_STAGE_ID, { title: "Ticket refreshed" });
    const nextCard = card(3, PLAN_STAGE_ID, { title: "Ticket continuation" });
    const data = initialData([oldCard], []);
    const lane = data.lanes[0]!;
    const freshLane = { ...lane, cards: [freshCard], cursor: "fresh-cursor" };
    const retry = deferredResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ lanes: [lane] }))
      .mockResolvedValueOnce(Response.json({ error: "Temporary failure" }, { status: 500 }))
      .mockImplementationOnce(() => retry.promise)
      .mockResolvedValueOnce(
        Response.json({ lane: { ...freshLane, cards: [nextCard], cursor: null } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<PipelinePageClient enableRealtime={false} initialData={data} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Ticket" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    view.rerender(
      <PipelinePageClient enableRealtime={false} initialData={initialData([freshCard], [])} />,
    );
    await act(async () => vi.advanceTimersByTimeAsync(200));
    const loadMore = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Load(?:ing)? more Plan sessions$/ });

    expect(screen.getByText("Ticket before refresh")).toBeTruthy();
    expect(
      screen.getByText("Couldn’t refresh matching sessions.", { selector: '[role="alert"]' }),
    ).toBeTruthy();
    expect(loadMore().disabled).toBe(true);
    expect(loadMore().textContent).toBe("Load more (1 of 2)");
    fireEvent.click(loadMore());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(loadMore().disabled).toBe(true);
    expect(screen.getByText("Ticket before refresh")).toBeTruthy();
    await act(async () => {
      retry.resolve(Response.json({ lanes: [freshLane] }));
    });
    expect(screen.queryByText("Couldn’t refresh matching sessions.")).toBeNull();
    expect(screen.queryByText("Ticket before refresh")).toBeNull();
    expect(screen.getByText("Ticket refreshed")).toBeTruthy();
    expect(loadMore().disabled).toBe(false);

    await act(async () => {
      fireEvent.click(loadMore());
    });
    expect(screen.getByText("Ticket continuation")).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
      cursor: "fresh-cursor",
      pipelineId: PIPELINE_ID,
      seenIds: [freshCard.id],
      stageId: PLAN_STAGE_ID,
    });
  });

  it("rebuilds the loaded filtered window from fresh scoped pages after a realtime change", async () => {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    const factoryId = "60000000-0000-4000-8000-000000000001";
    const first = card(3, PLAN_STAGE_ID, { title: "Ticket A" });
    const renamed = card(2, PLAN_STAGE_ID, { title: "Ticket B" });
    const replacement = card(1, PLAN_STAGE_ID, { title: "Ticket C" });
    const data = { ...initialData([first, renamed, replacement], []), factoryId };
    const lane = data.lanes[0]!;
    const continuation = deferredResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ lanes: [{ ...lane, cards: [first] }] }))
      .mockResolvedValueOnce(Response.json({ lane: { ...lane, cards: [renamed] } }))
      .mockResolvedValueOnce(
        Response.json({
          lanes: [{ ...lane, cards: [first], cursor: "fresh-cursor", totalCount: 2 }],
        }),
      )
      .mockImplementationOnce(() => continuation.promise);
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient initialData={data} />);
    await act(async () => vi.dynamicImportSettled());

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Ticket" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    const loadMore = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Load(?:ing)? more Plan sessions$/ });
    await act(async () => {
      fireEvent.click(loadMore());
    });
    expect(screen.getByText("Ticket B")).toBeTruthy();
    expect(screen.queryByText("Ticket C")).toBeNull();

    act(() => {
      supabase.getSessionsHandler()!({
        eventType: "UPDATE",
        new: {
          ...sessionRow({
            ...renamed,
            title: "No longer matches",
            updatedAt: "2026-07-18T06:00:00Z",
          }),
          factory_id: factoryId,
        },
      });
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText("Ticket B")).toBeTruthy();
    expect(loadMore().disabled).toBe(true);
    fireEvent.click(loadMore());
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const href = `/api/workspaces/${WORKSPACE_ID}/pipeline-dashboard?factory=${factoryId}&q=Ticket`;
    expect(fetchMock.mock.calls.map(([url, options]) => [url, options?.method ?? "GET"])).toEqual([
      [href, "GET"],
      [href, "POST"],
      [href, "GET"],
      [href, "POST"],
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
      cursor: "fresh-cursor",
      pipelineId: PIPELINE_ID,
      seenIds: [first.id],
      stageId: PLAN_STAGE_ID,
    });

    await act(async () => {
      continuation.resolve(
        Response.json({ lane: { ...lane, cards: [replacement], cursor: null, totalCount: 2 } }),
      );
    });
    expect(screen.getByText("Ticket A")).toBeTruthy();
    expect(screen.queryByText("Ticket B")).toBeNull();
    expect(screen.getByText("Ticket C")).toBeTruthy();
    expect(screen.getByText("2 matching sessions")).toBeTruthy();
  });

  it("waits for active paging before refreshing a filtered board from new server props", async () => {
    vi.useFakeTimers();
    const first = card(2, PLAN_STAGE_ID);
    const second = card(1, PLAN_STAGE_ID);
    const data = initialData([first], []);
    const lane = data.lanes[0]!;
    const pendingPage = deferredResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ lanes: [lane] }))
      .mockImplementationOnce(() => pendingPage.promise)
      .mockResolvedValueOnce(
        Response.json({ lanes: [{ ...lane, cards: [{ ...first, title: "Updated session" }] }] }),
      )
      .mockResolvedValueOnce(Response.json({ lane: { ...lane, cards: [second], cursor: null } }));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<PipelinePageClient enableRealtime={false} initialData={data} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: "Session" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(200));
    fireEvent.click(screen.getByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ }));
    view.rerender(<PipelinePageClient enableRealtime={false} initialData={initialData()} />);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Session 1")).toBeNull();

    await act(async () => {
      pendingPage.resolve(Response.json({ lane: { ...lane, cards: [second], cursor: null } }));
    });
    expect(screen.getByText("Session 1")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(200));

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(screen.getByText("Updated session")).toBeTruthy();
    expect(screen.getByText("Session 1")).toBeTruthy();
  });

  it("exposes a realtime insert after an exhausted full lane through lane-local pagination", async () => {
    const supabase = installSupabaseMock();
    const inserted = card(99, BUILD_STAGE_ID);
    const buildCards = Array.from({ length: 25 }, (_, index) => card(index + 10, BUILD_STAGE_ID));
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          lane: {
            cards: [inserted],
            cursor: null,
            id: BUILD_STAGE_ID,
            pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
            totalCount: 26,
          },
        }),
        { headers: { "content-type": "application/json" }, status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<PipelinePageClient initialData={initialData(undefined, buildCards)} />);
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());

    act(() => {
      supabase.getSessionsHandler()?.({ eventType: "INSERT", new: sessionRow(inserted) });
    });

    const loadMore = await screen.findByRole("button", {
      name: "Load more Build sessions",
    });
    expect(screen.queryByText("Session 99")).toBeNull();
    await userEvent.click(loadMore);

    await waitFor(() => expect(screen.getByText("Session 99")).toBeTruthy());
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      cursor: encodePipelineDashboardCursor({
        pipelineId: PIPELINE_ID,
        stageId: BUILD_STAGE_ID,
      }),
      pipelineId: PIPELINE_ID,
      seenIds: buildCards.map((session) => session.id).reverse(),
      stageId: BUILD_STAGE_ID,
    });
    expect(screen.queryByRole("button", { name: "Load more Build sessions" })).toBeNull();
  });

  it("preserves keyboard focus when realtime moves a card between known stages", async () => {
    const supabase = installSupabaseMock();
    render(<PipelinePageClient initialData={initialData()} />);
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());

    const sessionLink = screen.getByRole("link", { name: "Open session Session 1" });
    sessionLink.focus();
    expect(document.activeElement).toBe(sessionLink);

    const moved = {
      ...card(1, BUILD_STAGE_ID),
      updatedAt: "2026-07-18T06:00:00.000Z",
    };
    const unrelatedMove = {
      ...card(3, PLAN_STAGE_ID),
      updatedAt: "2026-07-18T06:01:00.000Z",
    };
    act(() => {
      supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: sessionRow(moved) });
      supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: sessionRow(unrelatedMove) });
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", { name: "Open session Session 1" }),
      ),
    );
    expect(screen.getByRole("tab", { name: /Build/ }).getAttribute("aria-selected")).toBe("true");
    expect(
      within(screen.getByRole("heading", { name: "Build" }).closest("section")!).getByText(
        "Session 1",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Session 1")).toHaveLength(1);
  });

  it("refreshes unknown realtime lanes and selects the focused card’s destination", async () => {
    const supabase = installSupabaseMock();
    const originalData = initialData();
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<PipelinePageClient initialData={originalData} />);
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());

    screen.getByRole("link", { name: "Open session Session 1" }).focus();
    const movedCard = card(1, REVIEW_STAGE_ID);
    act(() => {
      supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: sessionRow(movedCard) });
      supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: sessionRow(movedCard) });
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    expect(screen.getByText("Session 1")).toBeTruthy();

    const refreshedData: PipelineDashboardData = {
      ...originalData,
      lanes: [
        { ...originalData.lanes[0]!, cards: [], totalCount: 0 },
        originalData.lanes[1]!,
        {
          cards: [movedCard],
          cursor: null,
          description: "Review the work.",
          id: REVIEW_STAGE_ID,
          name: "Review",
          pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
          position: 3,
          slug: "review",
          totalCount: 1,
        },
      ],
    };

    await act(async () => pending.resolve(snapshotResponse(refreshedData)));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Review" })).toBeTruthy());
    expect(screen.getAllByText("Session 1")).toHaveLength(1);
    expect(screen.getByText("Session 3")).toBeTruthy();
    expect(
      view.container
        .querySelector(`[data-pipeline-stage-tab="${PIPELINE_ID}:${REVIEW_STAGE_ID}"]`)
        ?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Open session Session 1" }),
    );
  });

  it("keeps Profiler commits bounded to one card with 100 seeded sessions", async () => {
    const supabase = installSupabaseMock();
    const planCards = Array.from({ length: 50 }, (_, index) => card(index + 1, PLAN_STAGE_ID));
    const buildCards = Array.from({ length: 50 }, (_, index) => card(index + 51, BUILD_STAGE_ID));
    const commits: Array<{ id: string; phase: string }> = [];
    const onRender: ProfilerOnRenderCallback = (id, phase) => {
      commits.push({ id, phase });
    };

    render(
      <Profiler id="pipeline-board" onRender={onRender}>
        <PipelinePageClient initialData={initialData(planCards, buildCards)} />
      </Profiler>,
    );
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());
    expect(screen.getAllByRole("article")).toHaveLength(100);
    await waitFor(() =>
      expect(document.querySelector("time")?.getAttribute("aria-label")).not.toBe(
        formatUtcTimestamp(planCards[0]!.updatedAt),
      ),
    );
    commits.length = 0;
    mocked.cardLinkRenders.clear();

    const updated = {
      ...planCards[0]!,
      phaseStatus: "awaiting_review" as const,
      title: "Session 1 updated",
      updatedAt: "2026-07-18T08:00:00.000Z",
    };
    act(() => {
      supabase.getSessionsHandler()?.({ eventType: "UPDATE", new: sessionRow(updated) });
    });

    await waitFor(() => expect(screen.getByText("Session 1 updated")).toBeTruthy());
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.length).toBeLessThanOrEqual(2);
    expect(commits.every(({ id, phase }) => id === "pipeline-board" && phase === "update")).toBe(
      true,
    );
    expect([...mocked.cardLinkRenders.entries()]).toEqual([
      ["Review session Session 1 updated", 1],
    ]);
    expect(screen.getAllByRole("article")).toHaveLength(100);
  });

  it("skips re-rendering unchanged PipelineLane components on tab switch, load more, and unrelated card updates", async () => {
    const supabase = installSupabaseMock();
    const pendingLoadMore = deferredResponse();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(pendingLoadMore.promise));

    const planCard = card(1, PLAN_STAGE_ID, {
      phaseStatus: "awaiting_review",
      title: "Plan session",
    });
    const buildCard = card(2, BUILD_STAGE_ID, {
      phaseStatus: "in_progress",
      title: "Build session",
    });
    const reviewCard = card(3, REVIEW_STAGE_ID, {
      phaseStatus: "approved",
      title: "Review session",
    });

    const threeLaneData: PipelineDashboardData = {
      ...initialData([planCard], [buildCard]),
      lanes: [
        ...initialData([planCard], [buildCard]).lanes,
        {
          cards: [reviewCard],
          cursor: null,
          description: "Review the work.",
          id: REVIEW_STAGE_ID,
          name: "Review",
          pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
          position: 3,
          slug: "review",
          totalCount: 1,
        },
      ],
    };

    render(<PipelinePageClient initialData={threeLaneData} />);
    await waitFor(() => expect(supabase.getSessionsHandler()).toBeDefined());
    expect(mocked.laneStatusRenders).toEqual(["awaiting_review", "in_progress", "approved"]);

    mocked.laneStatusRenders.length = 0;
    mocked.cardLinkRenders.clear();

    // Switching activeLaneKey only re-renders the previously active and newly active lanes.
    await userEvent.click(screen.getByRole("tab", { name: /Build/ }));
    expect(mocked.laneStatusRenders).toEqual(["awaiting_review", "in_progress"]);
    expect(mocked.cardLinkRenders.size).toBe(0);

    mocked.laneStatusRenders.length = 0;

    // Changing loadingLaneKey on Plan only re-renders the Plan lane.
    fireEvent.click(screen.getByRole("button", { name: /^Load(?:ing)? more Plan sessions$/ }));
    expect(mocked.laneStatusRenders).toEqual(["awaiting_review"]);

    mocked.laneStatusRenders.length = 0;
    await act(async () =>
      pendingLoadMore.resolve(
        new Response(
          JSON.stringify({
            lane: {
              cards: [card(4, PLAN_STAGE_ID, { phaseStatus: "awaiting_review", title: "Plan 2" })],
              cursor: null,
              id: PLAN_STAGE_ID,
              pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
              totalCount: 2,
            },
          }),
          { status: 200 },
        ),
      ),
    );
    await waitFor(() => expect(screen.getByText("Plan 2")).toBeTruthy());
    expect(mocked.laneStatusRenders).toEqual(["awaiting_review"]);

    mocked.laneStatusRenders.length = 0;

    // Updating a card in Plan changes board.cardsById, but Build and Review lanes keep their cached visibleCards.
    act(() => {
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: sessionRow({
          ...planCard,
          title: "Plan session edited",
          updatedAt: "2026-07-18T08:00:00.000Z",
        }),
      });
    });
    expect(screen.getByText("Plan session edited")).toBeTruthy();
    expect(mocked.laneStatusRenders).toEqual(["awaiting_review"]);
  });

  it("discards superseded search responses and keeps the input and Clear responsive", async () => {
    installSupabaseMock();
    const data = initialData(
      [
        card(1, PLAN_STAGE_ID, { linearIssueId: "OP-353", title: "Alpha board" }),
        card(2, PLAN_STAGE_ID, { title: "Beta item" }),
      ],
      [card(3, BUILD_STAGE_ID, { title: "Gamma task" })],
    );
    const response = (index: number) =>
      Response.json({
        lanes: data.lanes.map((lane, position) => ({
          ...lane,
          cards: position === 0 ? [lane.cards[index]] : [],
          totalCount: position === 0 ? 1 : 0,
          cursor: null,
        })),
      });
    const superseded = deferredResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => superseded.promise)
      .mockResolvedValueOnce(response(1));
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient enableRealtime={false} initialData={data} />);

    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.getByText("Alpha board")).toBeTruthy();
    expect(screen.getByText("Beta item")).toBeTruthy();
    expect(screen.getByText("Gamma task")).toBeTruthy();

    const search = screen.getByRole("searchbox", { name: "Search Board sessions" });
    await userEvent.type(search, "  OP-353 ");

    expect((search as HTMLInputElement).value).toBe("  OP-353 ");
    expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]?.[0]).toContain("?q=OP-353");
    expect(screen.getByText("Updating results…", { exact: false })).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "Beta" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Beta item")).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => {
      superseded.resolve(response(0));
    });

    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByText("Alpha board")).toBeNull();
    expect(screen.getByText("Beta item")).toBeTruthy();
    expect(screen.queryByText("Gamma task")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect((search as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(3));
  });

  it("sends a maximum-length Unicode query without expanding it through client case folding", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ lanes: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<PipelinePageClient enableRealtime={false} initialData={initialData()} />);

    const query = `${"A".repeat(199)}İ`;
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Board sessions" }), {
      target: { value: query },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await act(async () => vi.advanceTimersByTimeAsync(200));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      new URL(String(fetchMock.mock.calls[0]?.[0]), "http://localhost").searchParams.get("q"),
    ).toBe(query);
  });
});

// The sidebar's archive and Undo call router.refresh() while the board is open. The refreshed
// page props are a snapshot read before the Realtime events below, and land after them.
describe("a route refresh that lands after newer Realtime rows", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function liveBoard() {
    vi.useFakeTimers();
    const supabase = installSupabaseMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => snapshotResponse(initialData())),
    );
    const view = render(<PipelinePageClient initialData={initialData()} />);
    await act(async () => {
      await vi.dynamicImportSettled();
      supabase.getStatusHandler()("SUBSCRIBED");
    });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    return { supabase, view };
  }
  const settle = () => act(async () => vi.advanceTimersByTimeAsync(60_000));

  it("keeps the newer review status", async () => {
    const { supabase, view } = await liveBoard();
    act(() =>
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: sessionRow(
          card(3, BUILD_STAGE_ID, {
            phaseStatus: "awaiting_review",
            updatedAt: "2026-07-17T01:00:00.000Z",
          }),
        ),
      }),
    );
    const link = () => screen.getByRole("link", { name: /Session 3/ }).getAttribute("aria-label");
    const live = link();
    expect(live).toMatch(/review/i);
    view.rerender(<PipelinePageClient initialData={initialData()} />);
    await settle();
    expect(link()).toBe(live);
  });

  it("does not bring back a session that was archived meanwhile", async () => {
    const { supabase, view } = await liveBoard();
    act(() =>
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: { ...sessionRow(card(3, BUILD_STAGE_ID)), archived_at: "2026-07-17T01:00:00.000Z" },
      }),
    );
    expect(screen.queryByText("Session 3")).toBeNull();
    view.rerender(<PipelinePageClient initialData={initialData()} />);
    await settle();
    expect(screen.queryByText("Session 3")).toBeNull();
  });

  it("brings back a session that was unarchived after its removal", async () => {
    const { supabase, view } = await liveBoard();
    act(() =>
      supabase.getSessionsHandler()?.({
        eventType: "UPDATE",
        new: { ...sessionRow(card(3, BUILD_STAGE_ID)), archived_at: "2026-07-17T01:00:00.000Z" },
      }),
    );
    const refreshed = initialData();
    for (const lane of refreshed.lanes)
      lane.cards = lane.cards.map((item) => ({ ...item, updatedAt: "2026-07-17T02:00:00.000Z" }));
    view.rerender(<PipelinePageClient initialData={refreshed} />);
    await settle();
    expect(screen.getByText("Session 3")).toBeTruthy();
  });
});
