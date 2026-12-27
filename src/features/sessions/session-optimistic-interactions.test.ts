// @vitest-environment jsdom

import { createElement, useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionDetailPageClient } from "@/features/sessions/detail/session-detail-page-client";
import { SessionActivityPlaceholder } from "@/features/sessions/detail/session-activity-presentation";
import type { SessionReviewData } from "@/features/sessions/detail/data";
import { SessionsPage } from "@/features/sessions/list/sessions-page";
import type { SessionListPageData } from "@/features/sessions/list/data";
import type { SessionSummary, SessionArtifactSummary } from "@/features/sessions/types";

vi.mock("@/features/sessions/detail/use-approval-review", () => ({
  useApprovalReview: () => ({
    value: { reviewRevision: 7, blockingCount: 0 },
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/features/sessions/detail/use-review-evidence", () => ({
  useReviewEvidence: () => ({ value: null, error: null, loading: false, refresh: vi.fn() }),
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

const mocked = vi.hoisted(() => {
  const channel = {
    on: vi.fn(),
    subscribe: vi.fn(),
  };
  channel.on.mockReturnValue(channel);
  channel.subscribe.mockReturnValue(channel);

  return {
    channel,
    fetch: vi.fn(),
    prefetch: vi.fn(),
    push: vi.fn(),
    refresh: vi.fn(),
    removeChannel: vi.fn(),
    replace: vi.fn(),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => ({
    prefetch: mocked.prefetch,
    push: mocked.push,
    refresh: mocked.refresh,
    replace: mocked.replace,
  }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({
    channel: () => mocked.channel,
    removeChannel: mocked.removeChannel,
  }),
}));

vi.mock("@/features/sessions/detail/artifact-panel", () => ({
  ARTIFACT_ID_PARAM: "artifactId",
  ARTIFACT_STAGE_PARAM: "artifactStage",
  ARTIFACT_VERSION_PARAM: "artifactVersion",
  ArtifactPanel: function ArtifactPanel({
    isDrafting,
    loadLatest,
    latestArtifact,
    onDisplayedArtifactChange,
  }: {
    isDrafting: boolean;
    loadLatest: boolean;
    latestArtifact: SessionArtifactSummary | null;
    onDisplayedArtifactChange?: (artifact: SessionArtifactSummary | null) => void;
  }) {
    useEffect(() => {
      onDisplayedArtifactChange?.(latestArtifact);
    }, [latestArtifact, onDisplayedArtifactChange]);
    return createElement(
      "div",
      null,
      isDrafting ? "Drafting artifact" : loadLatest ? "Artifact ready" : "Artifact",
    );
  },
}));

vi.mock("@/features/wallie/session-wallie-panel", () => ({
  SessionWalliePanel: () => null,
}));

const session: SessionSummary = {
  archivedAt: null,
  createdAt: "2026-07-17T10:00:00.000Z",
  currentArtifactId: "artifact-plan",
  currentArtifactVersion: 1,
  currentStageId: "stage-plan",
  currentStageName: "Plan",
  currentStagePosition: 0,
  currentStageSlug: "plan",
  id: "11111111-1111-4111-8111-111111111111",
  linearIssueId: null,
  linearIssueUrl: null,
  number: 1,
  phaseStatus: "awaiting_review",
  pipelineId: "pipeline-1",
  promptMd: "Ship the optimistic flow",
  pullRequestCount: 0,
  pullRequests: [],
  rejectionCount: 0,
  repositoryFullName: null,
  title: "Optimistic session",
  updatedAt: "2026-07-17T11:00:00.000Z",
  workspaceId: "workspace-1",
};

function makeDetailData(): SessionReviewData {
  return {
    creatorDisplayName: null,
    session: {
      archivedAt: session.archivedAt,
      artifacts: [],
      attachments: [],
      createdAt: session.createdAt,
      currentArtifactId: session.currentArtifactId,
      currentArtifactVersion: session.currentArtifactVersion,
      currentStageId: session.currentStageId,
      currentStageSlug: session.currentStageSlug,
      id: session.id,
      linearIssueId: session.linearIssueId,
      linearIssueUrl: session.linearIssueUrl,
      number: session.number,
      phaseCompletions: [],
      phaseStatus: session.phaseStatus,
      pipeline: {
        stages: [
          {
            description: "Plan",
            id: "stage-plan",
            name: "Plan",
            position: 0,
            slug: "plan",
          },
          {
            description: "Build",
            id: "stage-build",
            name: "Build",
            position: 1,
            slug: "build",
          },
        ],
      },
      promptMd: session.promptMd,
      pullRequests: [],
      rejectionCount: session.rejectionCount,
      title: session.title,
      updatedAt: session.updatedAt,
    },
    workspaceSlug: "acme",
  };
}

function makeListData(
  summary: SessionSummary,
  scope: "all" | "archived",
  latestRunStatus: SessionListPageData["sessions"][number]["latestRunStatus"] = null,
): SessionListPageData {
  return {
    hasAnySession: true,
    hasMore: false,
    nextCursor: null,
    onboarding: null,
    queryState: { cursor: null, query: "", scope, sort: "updated", stageSlug: null },
    scopeFacets: { active: 1, all: 1, archived: 0 },
    sessions: [{ ...summary, latestRunStatus }],
    stageFacets: [{ count: 1, name: "Plan", position: 0, slug: "plan" }],
    totalCount: 1,
    workspace: { id: "workspace-1", name: "Acme", slug: "acme" },
  };
}

function listView(initialData: SessionListPageData) {
  return createElement(OverlayProvider, null, createElement(SessionsPage, { initialData }));
}

describe("optimistic session interactions", () => {
  beforeEach(() => {
    class ResizeObserverStub {
      disconnect() {}
      observe() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.stubGlobal("fetch", mocked.fetch);
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mocked.channel.on.mockReturnValue(mocked.channel);
    mocked.channel.subscribe.mockReturnValue(mocked.channel);
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("withholds Stop while approval is pending or the new run identity is unavailable", async () => {
    let releaseResponse!: () => void;
    mocked.fetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          releaseResponse = () =>
            resolve(
              Response.json({
                archivedAt: null,
                artifactVersion: 0,
                currentStage: {
                  description: "Build",
                  id: "stage-build",
                  name: "Build",
                  position: 1,
                  slug: "build",
                },
                currentStageId: "stage-build",
                id: session.id,
                phaseStatus: "in_progress",
                rejectionCount: 0,
                updatedAt: "2026-07-17T12:00:00.000Z",
              }),
            );
        }),
    );

    const data = makeDetailData();
    data.session.artifacts = [
      {
        id: "artifact-plan",
        stageSlug: "plan",
        version: 1,
        payload: { summary: "Plan" },
        createdAt: data.session.updatedAt,
      },
    ];
    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
        initialData: data,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Plan" }));

    expect(screen.getByText("Artifact ready")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Plan: Completed" })).toBeNull();
    expect(screen.queryByText("Build queued.")).toBeNull();
    expect((screen.getByRole("button", { name: /Approving/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    const archive = screen.getByRole("button", { name: "Archive session" }) as HTMLButtonElement;
    expect(archive.disabled).toBe(true);
    fireEvent.click(archive);
    expect(mocked.fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();

    await act(async () => releaseResponse());
    expect(await screen.findByText("Build queued.")).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Stop run" }) as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );
  });

  it("keeps archive actions locked without claiming terminal approval while pending", async () => {
    let releaseResponse!: () => void;
    mocked.fetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          releaseResponse = () =>
            resolve(
              Response.json({
                archivedAt: "2026-07-17T12:00:00.000Z",
                artifactVersion: 1,
                currentStage: {
                  description: "Build",
                  id: "stage-build",
                  name: "Build",
                  position: 1,
                  slug: "build",
                },
                currentStageId: "stage-build",
                id: session.id,
                phaseStatus: "approved",
                rejectionCount: 0,
                updatedAt: "2026-07-17T12:00:00.000Z",
              }),
            );
        }),
    );
    const data = makeDetailData();
    data.session = {
      ...data.session,
      currentStageId: "stage-build",
      currentStageSlug: "build",
      currentArtifactId: "artifact-build",
      artifacts: [
        {
          id: "artifact-build",
          stageSlug: "build",
          version: 1,
          payload: { summary: "Build" },
          createdAt: data.session.updatedAt,
        },
      ],
    };

    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
        initialData: data,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Build" }));

    expect(screen.queryByRole("button", { name: "Unarchive session" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Session complete" })).toBeNull();
    const archive = screen.getByRole("button", { name: "Archive session" }) as HTMLButtonElement;
    expect(archive.disabled).toBe(true);
    expect(mocked.fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(archive);
    expect(mocked.fetch).toHaveBeenCalledTimes(1);

    await act(async () => releaseResponse());
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Unarchive session" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });

  it("reconciles the artifact version when Stop races run completion", async () => {
    const displayedRunId = "57100000-0000-4000-8000-000000000004";
    mocked.fetch.mockResolvedValue(
      Response.json({
        archivedAt: null,
        artifactVersion: 2,
        currentStage: {
          description: "Plan",
          id: "stage-plan",
          name: "Plan",
          position: 0,
          slug: "plan",
        },
        currentStageId: "stage-plan",
        id: session.id,
        phaseStatus: "awaiting_review",
        rejectionCount: 0,
        updatedAt: "2026-07-17T12:00:00.000Z",
      }),
    );
    const data = makeDetailData();
    data.session = {
      ...data.session,
      currentArtifactVersion: 0,
      phaseStatus: "in_progress",
    };

    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
        initialData: data,
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
        latestRun: {
          id: displayedRunId,
          stageId: data.session.currentStageId,
          status: "running",
          createdAt: data.session.createdAt,
          updatedAt: data.session.updatedAt,
        },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));

    await waitFor(() => expect(screen.getByText("Artifact ready")).toBeTruthy());
    const stopRequest = mocked.fetch.mock.calls.find(
      ([url]) => url === `/api/sessions/${session.id}/cancel`,
    );
    expect(JSON.parse(stopRequest?.[1].body)).toEqual({
      expectedRunId: displayedRunId,
      requestId: expect.any(String),
    });
    expect(screen.getByRole("button", { name: "Plan: Awaiting review" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
  });

  it("uses newer archive props when a keyed row survives soft navigation", () => {
    const view = render(listView(makeListData(session, "all")));
    expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy();

    view.rerender(
      listView(
        makeListData(
          {
            ...session,
            archivedAt: "2026-07-17T12:00:00.000Z",
            phaseStatus: "rejected",
            updatedAt: "2026-07-17T12:00:00.000Z",
          },
          "archived",
        ),
      ),
    );

    expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy();
    expect(screen.getByLabelText(/^Archived\./)).toBeTruthy();
  });

  it("hides an unarchived row optimistically before the response settles", () => {
    mocked.fetch.mockImplementation(() => new Promise<Response>(() => undefined));
    const archived = {
      ...session,
      archivedAt: "2026-07-17T12:00:00.000Z",
      updatedAt: "2026-07-17T12:00:00.000Z",
    };
    render(listView(makeListData(archived, "archived")));

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    const unarchiveItem = screen.getByRole("menuitem", { name: "Unarchive session" });
    expect(unarchiveItem.querySelector("svg")).not.toBeNull();
    fireEvent.click(unarchiveItem);

    expect(screen.queryByRole("link", { name: /Open session #1/ })).toBeNull();
  });

  it("removes an archived row immediately and restores it through the seven-second Undo toast", async () => {
    let releaseArchive!: () => void;
    mocked.fetch
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            releaseArchive = () =>
              resolve(
                Response.json({
                  archivedAt: "2026-07-17T12:00:00.000Z",
                  id: session.id,
                  phaseStatus: session.phaseStatus,
                  updatedAt: "2026-07-17T12:00:00.000Z",
                }),
              );
          }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: null,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T13:00:00.000Z",
        }),
      );

    render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionsPage, { initialData: makeListData(session, "all") }),
      ),
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    expect(screen.queryByRole("link", { name: /Open session #1/ })).toBeNull();
    expect(screen.getByText("Nothing left on this page")).toBeTruthy();
    expect(screen.getByText("Archiving session #1…", { exact: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

    await act(async () => releaseArchive());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy());
    await waitFor(() => expect(mocked.refresh).toHaveBeenCalledTimes(1));
  });

  it("toasts unarchive failures after the last archived row was already hidden", async () => {
    mocked.fetch.mockRejectedValueOnce(new Error("Network down"));
    const archived = {
      ...session,
      archivedAt: "2026-07-17T12:00:00.000Z",
      updatedAt: "2026-07-17T12:00:00.000Z",
    };
    render(listView(makeListData(archived, "archived")));

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Unarchive session" }));

    expect(screen.getByText("Nothing left on this page")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View all sessions" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText("Could not unarchive session #1.", { exact: true })).toBeTruthy(),
    );
    // Toast description + inline archiveError both surface the failure once the row restores.
    expect(
      screen.getAllByText("Unarchive not confirmed. Refresh the list or session to check.", {
        exact: true,
      }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy();
  });

  it("restores the last archived row when a newer re-archive replaces optimistic unarchive", async () => {
    const archivedAt = "2026-07-17T12:00:00.000Z";
    const rearchivedAt = "2026-07-17T14:00:00.000Z";
    const archived = { ...session, archivedAt, updatedAt: archivedAt };
    let releaseUnarchive!: () => void;
    mocked.fetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseUnarchive = () =>
            resolve(
              Response.json({
                archivedAt: null,
                id: session.id,
                phaseStatus: session.phaseStatus,
                updatedAt: "2026-07-17T13:00:00.000Z",
              }),
            );
        }),
    );
    const view = render(listView(makeListData(archived, "archived")));

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Unarchive session" }));
    view.rerender(
      listView(makeListData({ ...archived, updatedAt: "2026-07-17T12:30:00.000Z" }, "archived")),
    );
    expect(screen.getByText("Nothing left on this page")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open session #1/ })).toBeNull();

    await act(async () => releaseUnarchive());
    expect(screen.queryByRole("link", { name: /Open session #1/ })).toBeNull();

    view.rerender(
      listView(
        makeListData(
          { ...archived, archivedAt: rearchivedAt, updatedAt: rearchivedAt },
          "archived",
        ),
      ),
    );
    expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy();
    expect(screen.getByLabelText(/^Archived\./)).toBeTruthy();
    expect(screen.queryByText("Nothing left on this page")).toBeNull();
  });

  it("restores the optimistic row when the archive response is already active", async () => {
    mocked.fetch.mockResolvedValue(
      Response.json({
        archivedAt: null,
        id: session.id,
        phaseStatus: session.phaseStatus,
        updatedAt: "2026-07-17T13:00:00.000Z",
      }),
    );
    render(listView(makeListData(session, "all")));

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));

    await screen.findByText("Session #1 is not archived.");
    expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows Not running when archiving an active session whose archive response parks it", async () => {
    mocked.fetch.mockResolvedValue(
      Response.json({
        archivedAt: null,
        id: session.id,
        phaseStatus: "rejected",
        updatedAt: "2026-07-17T13:00:00.000Z",
      }),
    );
    render(listView(makeListData({ ...session, phaseStatus: "in_progress" }, "all", "running")));
    expect(document.querySelectorAll('.ui-status[data-status="in_progress"]')).toHaveLength(1);

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));

    await screen.findByText("Session #1 is not archived.");
    const stopped = document.querySelectorAll('.ui-status[data-status="rejected"]');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.textContent).toBe("Not running");
    expect(document.querySelectorAll('.ui-status[data-status="in_progress"]')).toHaveLength(0);
  });

  it("keeps the detail session active when the archive response is already active", async () => {
    mocked.fetch.mockResolvedValue(
      Response.json({
        archivedAt: null,
        id: session.id,
        phaseStatus: session.phaseStatus,
        updatedAt: "2026-07-17T13:00:00.000Z",
      }),
    );
    render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
          initialData: makeDetailData(),
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));

    await screen.findByText("Session #1 is not archived.");
    expect(screen.getByRole("button", { name: "Archive session" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows a committed archive after soft navigation to the Archived scope", async () => {
    const archivedAt = "2026-07-17T12:00:00.000Z";
    mocked.fetch.mockResolvedValue(
      Response.json({
        archivedAt,
        id: session.id,
        phaseStatus: session.phaseStatus,
        updatedAt: archivedAt,
      }),
    );
    const view = render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionsPage, { initialData: makeListData(session, "all") }),
      ),
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(1));

    view.rerender(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionsPage, {
          initialData: makeListData({ ...session, archivedAt, updatedAt: archivedAt }, "archived"),
        }),
      ),
    );

    expect(screen.getByRole("link", { name: /Open session #1/ })).toBeTruthy();
    expect(screen.getByLabelText(/^Archived\./)).toBeTruthy();
  });

  it("ignores an archive Undo after a newer archive replaces its version", async () => {
    mocked.fetch
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: "2026-07-17T12:00:00.000Z",
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T12:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: null,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T13:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: "2026-07-17T14:00:00.000Z",
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T14:00:00.000Z",
        }),
      );

    render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
          initialData: makeDetailData(),
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    await screen.findByRole("button", { name: "Unarchive session" });
    fireEvent.click(screen.getByRole("button", { name: "Unarchive session" }));
    await screen.findByRole("button", { name: "Archive session" });
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(3));

    const undoButtons = await screen.findAllByRole("button", { name: "Undo" });
    fireEvent.click(undoButtons[0]!);

    expect(mocked.fetch).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("button", { name: "Unarchive session" })).toBeTruthy();
  });

  it("keeps detail Undo valid after an unrelated title update", async () => {
    const archivedAt = "2026-07-17T12:00:00.000Z";
    mocked.fetch
      .mockResolvedValueOnce(
        Response.json({
          archivedAt,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: archivedAt,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: null,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T14:00:00.000Z",
        }),
      );
    const data = makeDetailData();
    const view = render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
          initialData: data,
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    view.rerender(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
          initialData: {
            ...data,
            session: {
              ...data.session,
              archivedAt,
              title: "Renamed while archived",
              updatedAt: "2026-07-17T13:00:00.000Z",
            },
          },
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        }),
      ),
    );
    await screen.findByText("Renamed while archived");
    fireEvent.click(undo);

    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(2));
    expect(mocked.fetch.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ expectedArchivedAt: archivedAt }),
      method: "DELETE",
    });
  });

  it("edits a detail title on click and saves it on blur without save controls", async () => {
    mocked.fetch.mockResolvedValue(
      Response.json({
        id: session.id,
        title: "Blur-saved title",
        updatedAt: "2026-07-17T12:00:00.000Z",
      }),
    );

    render(
      createElement(SessionDetailPageClient, {
        activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
        initialData: makeDetailData(),
        initialFormattedArtifact: null,
        initialFormattedArtifactKey: null,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Optimistic session" }));
    const input = screen.getByRole("textbox", { name: "Session #1 title" });
    fireEvent.change(input, { target: { value: "Blur-saved title" } });
    expect(screen.queryByRole("button", { name: /Save title/ })).toBeNull();
    fireEvent.blur(input);

    expect(screen.getByRole("heading", { name: "Blur-saved title" })).toBeTruthy();
    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(1));
    expect(mocked.fetch).toHaveBeenCalledWith(`/api/sessions/${session.id}`, {
      body: JSON.stringify({ title: "Blur-saved title" }),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Blur-saved title" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });

  it("refreshes the active destination after a detail archive Undo survives navigation", async () => {
    const archivedAt = "2026-07-17T12:00:00.000Z";
    mocked.fetch
      .mockResolvedValueOnce(
        Response.json({
          archivedAt,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: archivedAt,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: null,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T13:00:00.000Z",
        }),
      );

    const view = render(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
          initialData: makeDetailData(),
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    const undo = await screen.findByRole("button", { name: "Undo" });

    view.rerender(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionsPage, {
          initialData: makeListData({ ...session, archivedAt, updatedAt: archivedAt }, "archived"),
        }),
      ),
    );
    fireEvent.click(undo);

    await waitFor(() => expect(mocked.refresh).toHaveBeenCalledTimes(1));
    expect(mocked.fetch).toHaveBeenCalledTimes(2);
  });

  it("guards a list Undo that survives navigation against a newer archive", async () => {
    const firstArchivedAt = "2026-07-17T12:00:00.000Z";
    const newerArchivedAt = "2026-07-17T14:00:00.000Z";
    mocked.fetch
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: firstArchivedAt,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: firstArchivedAt,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: null,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: "2026-07-17T13:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: newerArchivedAt,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: newerArchivedAt,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          archivedAt: newerArchivedAt,
          id: session.id,
          phaseStatus: session.phaseStatus,
          updatedAt: newerArchivedAt,
        }),
      );

    const view = render(listView(makeListData(session, "all")));
    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    await screen.findByRole("button", { name: "Undo" });

    const detailData = makeDetailData();
    detailData.session.archivedAt = firstArchivedAt;
    detailData.session.updatedAt = firstArchivedAt;
    view.rerender(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionDetailPageClient, {
          activity: createElement(SessionActivityPlaceholder, null, "Loading run history…"),
          initialData: detailData,
          initialFormattedArtifact: null,
          initialFormattedArtifactKey: null,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Unarchive session" }));
    await screen.findByRole("button", { name: "Archive session" });
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(3));

    const undoButtons = await screen.findAllByRole("button", { name: "Undo" });
    fireEvent.click(undoButtons[0]!);
    await waitFor(() => expect(mocked.fetch).toHaveBeenCalledTimes(4));

    expect(mocked.fetch.mock.calls[3]?.[1]).toMatchObject({
      body: JSON.stringify({ expectedArchivedAt: firstArchivedAt }),
      method: "DELETE",
    });
    expect(screen.getByRole("button", { name: "Unarchive session" })).toBeTruthy();
  });

  it("keeps a newer server title when an older save response arrives late", async () => {
    let releaseResponse!: () => void;
    mocked.fetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          releaseResponse = () =>
            resolve(
              Response.json({
                id: session.id,
                title: "Older saved title",
                updatedAt: "2026-07-17T12:00:00.000Z",
              }),
            );
        }),
    );
    const view = render(listView(makeListData(session, "all")));

    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for session #1" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session #1 title" }), {
      target: { value: "Older saved title" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save title for session #1" }));

    view.rerender(
      listView(
        makeListData(
          {
            ...session,
            title: "Newer server title",
            updatedAt: "2026-07-17T13:00:00.000Z",
          },
          "all",
        ),
      ),
    );

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Newer server title/ })).toBeTruthy(),
    );
    await act(async () => releaseResponse());
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Newer server title/ })).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /Older saved title/ })).toBeNull();
  });
});
