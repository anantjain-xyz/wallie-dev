// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SessionExecutionProvider } from "@/features/sessions/detail/execution-summary";
import { SessionExecutionSummary } from "@/features/sessions/detail/session-execution-summary";
import {
  SessionActivityPresentationProvider,
  type SessionActivityPresentation,
} from "@/features/sessions/detail/session-activity-presentation";
import { SessionWalliePanel } from "@/features/wallie/session-wallie-panel";
import { RunActivityLink } from "@/features/sessions/review/run-activity-link";
import type { WallieRun, WallieSessionData } from "@/features/wallie/types";
import type { WorkspaceMember } from "@/features/workspace-members/types";
import type { Database } from "@/lib/supabase/database.types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseRunFailure } from "@/lib/pipeline/run-failure";

const deferredClient = vi.hoisted(() => ({
  load: vi.fn<() => Promise<SupabaseClient<Database>>>(),
}));

vi.mock("@/lib/supabase/deferred-browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/deferred-browser")>()),
  loadSupabaseBrowserClient: deferredClient.load,
}));

// The transcript has its own tests; here it only needs to open for the right run.
vi.mock("@/features/wallie/run-transcript-live", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/wallie/run-transcript-live")>()),
  SessionRunTranscript: ({ runId, workspaceId }: { runId: string; workspaceId: string }) => (
    <div data-testid="run-transcript" data-transcript={`${workspaceId}/${runId}`} />
  ),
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

const offlineMember: WorkspaceMember = {
  avatarUrl: null,
  fullName: "Riley Offline",
  id: "member-offline",
  isActive: true,
  kind: "human",
  role: "member",
  userId: "user-offline",
  username: "riley",
};

function run(index: number, overrides: Partial<WallieRun> = {}): WallieRun {
  const id = `run-${index}`;
  return {
    attemptCount: 1,
    branchName: null,
    canCancel: false,
    canRetry: false,
    captureAttemptCount: 1,
    createdAt: `2026-07-18T12:${(59 - index).toString().padStart(2, "0")}:00.000Z`,
    finishedAt: "2026-07-18T13:00:00.000Z",
    id,
    isActive: false,
    isTerminal: true,
    lastActivityAt: "2026-07-18T13:00:00.000Z",
    messages: [],
    modelName: "gpt-5",
    modelProvider: "codex",
    requestedByMember: null,
    requestedByMemberId: null,
    runType: "code",
    sandboxId: null,
    sandboxProvider: null,
    startedAt: "2026-07-18T12:00:00.000Z",
    stageId: null,
    stageName: `Stage ${index}`,
    stageSlug: `stage-${index}`,
    status: "success",
    updatedAt: "2026-07-18T13:00:00.000Z",
    usage: {
      inputTokens: null,
      outputTokens: null,
      totalCostUsd: null,
      tokenProvenance: "unavailable",
      costProvenance: "unavailable",
      finalized: true,
    },
    ...overrides,
  };
}

function data(
  runs: WallieRun[],
  hasOlder = false,
  overrides: Partial<WallieSessionData> = {},
): WallieSessionData {
  return {
    blockingReasons: [],
    canEnqueue: true,
    loadedMessageRunIds: [],
    mode: "code",
    nextRunCursor: hasOlder
      ? {
          createdAt: runs.at(-1)?.createdAt ?? "2026-07-18T12:00:00.000Z",
          id: runs.at(-1)?.id ?? "run-20",
        }
      : null,
    repository: {
      defaultBranch: "main",
      defaultProgrammingLanguage: "TypeScript",
      fullName: "acme/wallie",
      htmlUrl: "https://github.com/acme/wallie",
      id: "repository-1",
      isArchived: false,
      isPrivate: true,
    },
    requiresVercelSandbox: false,
    runs,
    stallTimeoutMs: 900_000,
    vercelSandboxConnection: {
      connected: false,
      lastValidationError: null,
      projectId: null,
      projectName: null,
      status: "missing",
      teamId: null,
    },
    workspaceMembers: [],
    ...overrides,
  };
}

type ChangeCallback = (payload: { eventType: string; new: unknown }) => void;

function workerNote(runId: string, text: string, kind = "worker_progress") {
  return {
    agent_run_id: runId,
    created_at: "2026-07-18T13:00:00.000Z",
    id: `note:${runId}:${text}`,
    kind,
    message_md: text,
  };
}

function activityEvent(
  runId: string,
  sequence: number,
  kind: string,
  payload: unknown,
  createdAt = "2026-07-18T13:00:00.000Z",
) {
  return {
    agent_run_id: runId,
    attempt_count: 1,
    created_at: createdAt,
    kind,
    payload,
    schema_version: 1,
    sequence,
  };
}

type ActivityRows = Record<string, Array<Record<string, unknown>>>;

function fakeSupabase(
  messages: ActivityRows = {},
  hold?: (table: string, runId: string) => Promise<void> | undefined,
) {
  const activeChannels = new Set<FakeChannel>();
  const channels: FakeChannel[] = [];
  const messageQueries: string[] = [];

  class FakeChannel {
    readonly changeCallbacks = new Map<string, ChangeCallback>();
    changeCallback: ChangeCallback | null = null;
    statusCallback: ((status: string) => void) | null = null;

    constructor(readonly name: string) {}

    on(_event: string, config: { table: string }, callback: ChangeCallback) {
      this.changeCallbacks.set(config.table, callback);
      this.changeCallback = callback;
      return this;
    }

    subscribe(callback?: (status: string) => void) {
      this.statusCallback = callback ?? null;
      activeChannels.add(this);
      return this;
    }
  }

  const supabase = {
    channel: vi.fn((name: string) => {
      const channel = new FakeChannel(name);
      channels.push(channel);
      return channel;
    }),
    from: vi.fn((table: string) => ({
      select: () => {
        let runId = "";
        let captureAttemptCount: number | undefined;
        const builder = {
          eq: (column: string, value: string | number) => {
            if (column === "agent_run_id" && typeof value === "string") runId = value;
            if (column === "attempt_count" && typeof value === "number") {
              captureAttemptCount = value;
            }
            return builder;
          },
          in: (_column: string, kinds: string[]) => ({
            order: () => ({
              limit: () => {
                const canonical = table === "agent_run_events";
                const data = (messages[runId] ?? []).filter(
                  (row) =>
                    (canonical
                      ? row.attempt_count === captureAttemptCount
                      : !("sequence" in row)) && kinds.includes(String(row.kind)),
                );
                if (canonical) messageQueries.push(runId);
                const result = (hold?.(table, runId) ?? Promise.resolve()).then(() => ({
                  data,
                  error: null,
                }));
                return Object.assign(result, { abortSignal: () => result });
              },
            }),
          }),
        };
        return builder;
      },
    })),
    removeChannel: vi.fn(async (channel: FakeChannel) => {
      activeChannels.delete(channel);
      queueMicrotask(() => channel.statusCallback?.("CLOSED"));
      return "ok";
    }),
  };

  return {
    activeChannels,
    channels,
    messageQueries,
    supabase: supabase as unknown as SupabaseClient<Database>,
  };
}

async function subscribeChannels(
  fake: ReturnType<typeof fakeSupabase>,
  predicate: (name: string) => boolean = () => true,
) {
  for (const channel of [...fake.activeChannels].filter((entry) => predicate(entry.name))) {
    await act(async () => channel.statusCallback?.("SUBSCRIBED"));
  }
  await settleRecovery();
}

async function settleRecovery() {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 250)));
}

let idleCallback: (() => void) | null;

beforeEach(() => {
  deferredClient.load.mockReset();
  window.history.replaceState(null, "", "/");
  idleCallback = null;
  Object.defineProperty(window, "requestIdleCallback", {
    configurable: true,
    value: vi.fn((callback: () => void) => {
      idleCallback = callback;
      return 1;
    }),
  });
  Object.defineProperty(window, "cancelIdleCallback", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function panel(
  initialData: WallieSessionData,
  supabase?: SupabaseClient<Database>,
  presentation?: SessionActivityPresentation,
) {
  return render(
    <SessionWalliePanel
      initialData={initialData}
      presentation={presentation}
      session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
      supabase={supabase}
      workspaceSlug="acme"
    />,
  );
}

describe("SessionWalliePanel run history lifecycle", () => {
  it.each([
    {
      label: "completed",
      phaseStatus: "approved",
      status: "success",
      archivedAt: null,
      eligible: false,
    },
    {
      label: "awaiting review",
      phaseStatus: "awaiting_review",
      status: "success",
      archivedAt: null,
      eligible: true,
    },
    { label: "failed", phaseStatus: "rejected", status: "error", archivedAt: null, eligible: true },
    {
      label: "canceled",
      phaseStatus: "rejected",
      status: "canceled",
      archivedAt: null,
      eligible: true,
    },
    {
      label: "archived",
      phaseStatus: "rejected",
      status: "canceled",
      archivedAt: "2026-11-08T20:00:00.000Z",
      eligible: false,
    },
    {
      label: "in progress",
      phaseStatus: "in_progress",
      status: "running",
      archivedAt: null,
      eligible: false,
    },
  ] as const)("derives historical retry eligibility for $label sessions", async (scenario) => {
    const fake = fakeSupabase();
    const active = scenario.status === "running";
    const current = run(1, {
      stageId: "build",
      stageName: "Build",
      attemptCount: 3,
      status: scenario.status,
      isActive: active,
      isTerminal: !active,
      canRetry: scenario.status === "error" || scenario.status === "canceled",
      canCancel: active,
    });
    const historical = run(2, {
      stageId: "plan",
      stageName: "Plan",
      status: "error",
      canRetry: true,
      attemptCount: 2,
    });
    const view = render(
      <SessionWalliePanel
        initialData={data([current, historical])}
        initialNow="2026-07-18T13:30:00.000Z"
        presentation={{
          currentStage: { id: "build", name: "Build", phaseStatus: scenario.phaseStatus },
          stopControl: undefined,
        }}
        session={{ archivedAt: scenario.archivedAt, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );
    const article = view.container.querySelector('[data-run-id="run-2"]');
    expect(article).not.toBeNull();
    const history = within(article as HTMLElement);
    expect(history.getByText("Attempt 2")).toBeTruthy();
    expect(article?.querySelector('time[data-time-display="absolute"]')).not.toBeNull();
    expect(history.queryByRole("button", { name: /Retry (Build|Plan)/ })).toBeNull();
    // A queued, running, or completed attempt has no retry to explain. The reason belongs to
    // the failed attempt that lacks one, once that attempt is on screen.
    expect(screen.queryByText(/Wait for it to finish before retrying/)).toBeNull();
    expect(screen.queryByText(/Historical attempts are read-only/)).toBeNull();
    fireEvent.click(
      history.getByRole("button", {
        name: /^Failed Plan run Attempt 2\b/,
        expanded: false,
      }),
    );
    expect(Boolean(history.queryByRole("button", { name: "Retry Build" }))).toBe(scenario.eligible);
    if (!scenario.eligible)
      expect(screen.queryByRole("button", { name: /Retry (Build|Plan)/ })).toBeNull();
    if (scenario.phaseStatus === "approved")
      expect(history.getByText(/Historical attempts are read-only/)).toBeTruthy();
    if (scenario.archivedAt)
      expect(screen.getByText("Wallie is inactive in this archived session.")).toBeTruthy();
    if (active) expect(history.getByText(/Wait for it to finish before retrying/)).toBeTruthy();
  });

  it("requires current session context before offering a retry", () => {
    const view = panel(
      data([run(1, { status: "error", canRetry: true })]),
      fakeSupabase().supabase,
    );
    expect(screen.queryByRole("button", { name: /Retry (Build|Plan)/ })).toBeNull();
    expect(
      view.getByText(/Refresh the session to load the current stage before retrying/),
    ).toBeTruthy();
  });

  it.each([
    { sessionMode: "project", sourceMode: "code", blocked: true },
    { sessionMode: "code", sourceMode: "project", blocked: false },
  ] as const)(
    "checks setup for the selected $sourceMode run rather than current $sessionMode mode",
    ({ sessionMode, sourceMode, blocked }) => {
      const fake = fakeSupabase();
      const view = panel(
        data(
          [
            run(1, { stageId: "build", stageName: "Build" }),
            run(2, {
              stageId: "plan",
              stageName: "Plan",
              status: "canceled",
              runType: sourceMode,
              attemptCount: 2,
            }),
          ],
          false,
          { mode: sessionMode, repository: null },
        ),
        fake.supabase,
        {
          currentStage: { id: "build", name: "Build", phaseStatus: "awaiting_review" },
          stopControl: undefined,
        },
      );
      const source = view.container.querySelector('[data-run-id="run-2"]');
      if (!(source instanceof HTMLElement)) throw new Error("Historical run was not rendered");
      const history = within(source);
      expect(screen.queryByText(/Setup needed before/)).toBeNull();
      fireEvent.click(history.getByRole("button", { expanded: false }));
      const retry = history.getByRole("button", { name: "Retry Build" });
      expect(retry.hasAttribute("disabled")).toBe(blocked);
      const descriptionId = retry.getAttribute("aria-describedby");
      if (!descriptionId) throw new Error("Retry is missing its effect description");
      const description = document.getElementById(descriptionId);
      if (blocked) {
        // A disabled Retry says what blocks it, not what it would do.
        expect(description?.textContent).toBe(
          "Retry is unavailable. This run requires a linked repository. Link a GitHub repository before retrying.",
        );
      } else {
        expect(description?.textContent).toContain("Queues another attempt for Build.");
        expect(description?.textContent).toContain("Earlier attempts stay in history.");
        expect(description?.textContent).toContain("Completed stages won’t rerun.");
        expect(description?.textContent).toContain(
          "The current review closes when the retry starts.",
        );
      }
      fireEvent.click(history.getByText("Run details"));
      expect(history.getByText(/Requires setup for this run/).textContent).toContain(
        `Requires setup for this run’s ${sourceMode} mode. Execution uses code mode if a repository is linked when the attempt starts, otherwise project mode.`,
      );
    },
  );

  it("leads each stage with its latest run and folds superseded attempts", () => {
    const fake = fakeSupabase();
    const view = panel(
      data([
        run(1, { stageId: "build", stageName: "Build", attemptCount: 3 }),
        run(2, { stageId: "build", stageName: "Build", attemptCount: 2, status: "error" }),
        run(3, { stageId: "plan", stageName: "Plan", attemptCount: 2 }),
        run(4, { stageId: "plan", stageName: "Plan", attemptCount: 1, status: "canceled" }),
      ]),
      fake.supabase,
      {
        currentStage: { id: "build", name: "Build", phaseStatus: "approved" },
        stopControl: undefined,
      },
    );
    expect(
      screen.getByRole("article", { name: "Latest Wallie run" }).getAttribute("data-run-id"),
    ).toBe("run-1");
    expect(screen.getByText("Latest Build attempt")).toBeTruthy();
    const earlierStage = view.container.querySelector('[data-run-id="run-3"]');
    if (!(earlierStage instanceof HTMLElement)) throw new Error("Earlier stage was not rendered");
    expect(earlierStage.closest("details")).toBeNull();
    expect(within(earlierStage).getByText("Earlier stage")).toBeTruthy();
    // Superseded attempts fold, closed, under their stage, each a one-line row.
    const groups = [...view.container.querySelectorAll("details[data-superseded-attempts]")];
    expect(groups.map((group) => group.querySelector("summary")?.textContent)).toEqual([
      "1 earlier Build attempt",
      "1 earlier Plan attempt",
    ]);
    for (const [id, group] of [
      ["run-2", groups[0]],
      ["run-4", groups[1]],
    ] as const) {
      const article = view.container.querySelector(`[data-run-id="${id}"]`);
      if (!(article instanceof HTMLElement)) throw new Error(`Historical ${id} was not rendered`);
      expect(article.closest("details")).toBe(group);
      expect((group as HTMLDetailsElement).open).toBe(false);
      expect(within(article).queryByText(/run$/)).toBeNull();
      expect(
        article.querySelector('time[data-time-display="absolute"]')?.getAttribute("datetime"),
      ).toBeTruthy();
    }
    expect(earlierStage.compareDocumentPosition(groups[1]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByRole("button", { name: /Retry (Build|Plan)/ })).toBeNull();
  });

  it("locks duplicate retry submits and displays authoritative server refusal", async () => {
    let complete: ((response: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return pending;
      return Response.json({ runs: [], nextCursor: null });
    });
    vi.stubGlobal("fetch", fetchMock);
    panel(
      data([run(1, { status: "error", canRetry: true, stageId: "build" })]),
      fakeSupabase().supabase,
      {
        currentStage: { id: "build", name: "Build", phaseStatus: "rejected" },
        stopControl: undefined,
      },
    );
    const button = screen.getByRole("button", { name: "Retry Build" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Retrying…" }).hasAttribute("disabled")).toBe(true);
    await act(async () =>
      complete?.(
        Response.json(
          { code: "session_not_runnable", error: "Private diagnostic." },
          { status: 409 },
        ),
      ),
    );
    expect(
      await screen.findByText(
        "This run can’t be retried. Reload run history to check the latest attempt.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry Build" }).hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("replaces the uncertain retry warning only after manually reloading run history", async () => {
    const failed = run(1, { status: "error", canRetry: true, stageId: "build" });
    const fake = fakeSupabase();
    let readStatus = 200;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({}, { status: 503 });
      return Response.json({ runs: [failed], nextCursor: null }, { status: readStatus });
    });
    vi.stubGlobal("fetch", fetchMock);
    panel(data([failed]), fake.supabase, {
      currentStage: { id: "build", name: "Build", phaseStatus: "rejected" },
      stopControl: undefined,
    });
    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    fireEvent.click(screen.getByRole("button", { name: "Retry Build" }));

    const unconfirmed = "Rerun not confirmed. Check run history before trying again.";
    expect(await screen.findByText(unconfirmed)).toBeTruthy();
    const reload = screen.getByRole("button", { name: "Reload run history" });
    reload.focus();
    readStatus = 503;
    const reads = fetchMock.mock.calls.length;
    fireEvent.click(reload);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(reads));
    expect(screen.getByText(unconfirmed)).toBeTruthy();
    await settleRecovery();

    readStatus = 200;
    fireEvent.click(reload);
    expect(
      await screen.findByText(
        "Run history reloaded. Check the latest attempt before trying again.",
        {},
        { timeout: 2_500 },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(unconfirmed)).toBeNull();
    expect(screen.queryByText("Retry queued.")).toBeNull();
    expect(document.activeElement).toBe(reload);
  });

  it("keeps the recorded cause visible while loading and collapsing agent test output", async () => {
    const failed = run(1, {
      status: "error",
      failure: parseRunFailure('{"version":1,"category":"timeout","code":"timeout"}'),
    });
    const fake = fakeSupabase({
      "run-1": [
        {
          agent_run_id: "run-1",
          created_at: "2026-07-18T12:59:00.000Z",
          id: "test-error",
          kind: "worker_error",
          message_md: "Unit tests failed. API_KEY=private-test-key",
        },
      ],
    });
    panel(data([failed]), fake.supabase);

    expect(screen.getByText(/^Timeout: The run exceeded/)).toBeTruthy();
    expect(screen.getByText(/Check the activity and timeout settings/)).toBeTruthy();
    expect(fake.messageQueries).toEqual([]);
    const toggle = screen.getByRole("button", { name: "View transcript", expanded: false });
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Hide transcript", expanded: true })).toBe(toggle);
    expect(screen.getByTestId("run-transcript").dataset.transcript).toBe("workspace-1/run-1");
    const notes = within(await screen.findByRole("list", { name: "Wallie notes" }));
    expect(screen.getByText(/^Timeout: The run exceeded/)).toBeTruthy();
    expect(notes.getByText(/Unit tests failed\./).textContent).toContain("[redacted]");
    expect(document.body.textContent).not.toContain("private-test-key");

    fireEvent.click(toggle);
    expect(screen.getByText(/^Timeout: The run exceeded/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Wallie notes" })).toBeNull();
    expect(screen.queryByTestId("run-transcript")).toBeNull();
    expect(screen.queryByText("Failure cause wasn’t recorded")).toBeNull();
  });

  it("learns terminal failure metadata live without treating agent errors as its cause", async () => {
    const failed = run(1, { status: "error" });
    const fake = fakeSupabase();
    panel(data([failed]), fake.supabase);
    await act(async () => idleCallback?.());
    const channel = fake.channels.find((entry) =>
      entry.name.startsWith("wallie-summary-messages:"),
    );
    expect(channel).toBeDefined();
    expect(screen.getByText("Failure cause wasn’t recorded")).toBeTruthy();

    await act(async () => {
      channel?.changeCallbacks.get("agent_run_events")?.({
        eventType: "INSERT",
        new: activityEvent(failed.id, 1, "terminal", {
          status: "failed",
          message: "Tests failed during execution",
        }),
      });
    });
    expect(screen.getByText("Failure cause wasn’t recorded")).toBeTruthy();
    await act(async () => {
      channel?.changeCallback?.({
        eventType: "INSERT",
        new: {
          agent_run_id: failed.id,
          created_at: "2026-07-18T13:00:01.000Z",
          id: "terminal-failure",
          kind: "run_failure",
          message_md:
            '{"version":1,"category":"publication","code":"publication","secret":"private-value"}',
        },
      });
    });
    expect(screen.getByText(/^Publication: Wallie could not preserve/)).toBeTruthy();
    expect(screen.getByText(/Check retained source recovery/)).toBeTruthy();
    expect(screen.queryByText("Failure cause wasn’t recorded")).toBeNull();
    expect(document.body.textContent).not.toContain("private-value");
    expect(screen.queryByText("Tests failed during execution")).toBeNull();
  });

  it("renders and opens existing activity while the browser client is loading", async () => {
    const fake = fakeSupabase({
      "run-1": [workerNote("run-1", "Loaded after the browser client")],
    });
    let finish!: (client: SupabaseClient<Database>) => void;
    deferredClient.load.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const view = panel(data([run(1)]));

    expect(view.container.querySelectorAll("[data-run-id]")).toHaveLength(1);
    fireEvent.click(view.container.querySelector('[data-run-id="run-1"] button[aria-expanded]')!);
    expect(screen.getByTestId("run-transcript")).toBeTruthy();
    await act(async () => idleCallback?.());
    expect(fake.supabase.channel).not.toHaveBeenCalled();
    expect(fake.supabase.from).not.toHaveBeenCalled();

    await act(async () => finish(fake.supabase));
    await screen.findByText("Loaded after the browser client");
    expect(fake.messageQueries).toEqual(["run-1"]);
    expect(fake.activeChannels.size).toBe(2);
  });

  it.each(["unmount", "pagehide"])(
    "does not start message queries when the browser client loads after %s",
    async (departure) => {
      const fake = fakeSupabase();
      let finish!: (client: SupabaseClient<Database>) => void;
      deferredClient.load.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const view = panel(data([run(1)]));
      await act(async () => idleCallback?.());
      if (departure === "unmount") view.unmount();
      else act(() => window.dispatchEvent(new Event("pagehide")));

      await act(async () => finish(fake.supabase));
      expect(fake.supabase.from).not.toHaveBeenCalled();
      if (departure === "unmount") expect(fake.supabase.channel).not.toHaveBeenCalled();
    },
  );

  it("ignores a superseded provenance lookup while the browser client loads", async () => {
    const fake = fakeSupabase();
    let finish!: (client: SupabaseClient<Database>) => void;
    deferredClient.load.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    panel(data([run(1)], false, { loadedMessageRunIds: ["run-1"] }));
    await act(async () => {
      window.history.replaceState(null, "", "#wallie-run-50300000-0000-4000-8000-000000000002");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(deferredClient.load).toHaveBeenCalled();
    await act(async () => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      finish(fake.supabase);
    });

    expect(fake.supabase.from).not.toHaveBeenCalled();
    expect(screen.queryByText(/The linked run is unavailable/)).toBeNull();
  });

  it("lets an expanded run retry when the browser client cannot load", async () => {
    const fake = fakeSupabase({
      "run-1": [workerNote("run-1", "Loaded on retry")],
    });
    deferredClient.load.mockRejectedValue(new Error("SDK chunk unavailable"));
    const view = panel(data([run(1)]));
    const toggle = view.container.querySelector('[data-run-id="run-1"] button[aria-expanded]')!;
    fireEvent.click(toggle);

    await screen.findByText("Couldn’t load this run’s messages. Close and reopen it to retry.");
    deferredClient.load.mockResolvedValue(fake.supabase);
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await screen.findByText("Loaded on retry");
  });

  it("opens and focuses the exact run activity linked from revision review", async () => {
    const id = "50300000-0000-4000-8000-000000000001";
    const fake = fakeSupabase();
    const view = panel(data([run(1, { id })]), fake.supabase);
    await act(async () => {
      window.location.hash = `wallie-run-${id}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() =>
      expect(
        view.container
          .querySelector(`[data-run-id="${id}"] button[aria-expanded]`)
          ?.getAttribute("aria-expanded"),
      ).toBe("true"),
    );
    await waitFor(() => expect(document.activeElement?.id).toBe(`wallie-run-${id}`));
    render(<RunActivityLink runId={id}>Open producing run again</RunActivityLink>);
    fireEvent.click(view.container.querySelector(`[data-run-id="${id}"] button[aria-expanded]`)!);
    expect(
      view.container
        .querySelector(`[data-run-id="${id}"] button[aria-expanded]`)
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("link", { name: "Open producing run again" }));
    await waitFor(() =>
      expect(
        view.container
          .querySelector(`[data-run-id="${id}"] button[aria-expanded]`)
          ?.getAttribute("aria-expanded"),
      ).toBe("true"),
    );
  });
  it("scopes an off-page provenance lookup and reports unavailable runs without opening another session", async () => {
    const id = "50300000-0000-4000-8000-000000000002";
    let linkedRow: Record<string, unknown> | null = null;
    const filters: Array<[string, string]> = [];
    const builder = {
      select: () => builder,
      eq: (key: string, value: string) => {
        filters.push([key, value]);
        return builder;
      },
      maybeSingle: async () => ({ data: linkedRow, error: null }),
    };
    const fake = fakeSupabase();
    const catalog = vi.fn(async () => ({
      data: linkedRow ? [{ run_id: id, stage_ordinal: 3 }] : [],
      error: null,
    }));
    Object.assign(fake.supabase, { rpc: catalog });
    const original = fake.supabase.from.bind(fake.supabase);
    vi.spyOn(fake.supabase, "from").mockImplementation(((table: string) =>
      table === "agent_runs" ? builder : original(table as never)) as never);
    const view = panel(data([run(1)]), fake.supabase);
    await act(async () => {
      window.history.replaceState(null, "", `#wallie-run-${id}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await screen.findByText(/The linked run is unavailable in this session/);
    expect(filters).toEqual(
      expect.arrayContaining([
        ["id", id],
        ["workspace_id", "workspace-1"],
        ["session_id", "session-1"],
      ]),
    );
    linkedRow = {
      id,
      status: "success",
      model_provider: "codex",
      model_name: "test",
      // The job's claim count, which restarts after each rejection.
      attempt_count: 1,
      created_at: "2026-07-18T14:00:00Z",
      updated_at: "2026-07-18T14:00:00Z",
      finished_at: "2026-07-18T14:01:00Z",
      started_at: "2026-07-18T14:00:00Z",
      last_activity_at: null,
      stage_id: null,
      stage_slug: null,
      stage_name: "Recovered",
      run_type: "code",
      triggered_by_member_id: null,
      branch_name: null,
      sandbox_id: null,
      sandbox_provider: null,
    };
    render(<RunActivityLink runId={id}>Retry the same run link</RunActivityLink>);
    fireEvent.click(screen.getByRole("link", { name: "Retry the same run link" }));
    await waitFor(() =>
      expect(
        view.container
          .querySelector(`[data-run-id="${id}"] button[aria-expanded]`)
          ?.getAttribute("aria-expanded"),
      ).toBe("true"),
    );
    expect(screen.queryByText(/The linked run is unavailable in this session/)).toBeNull();
    expect(catalog).toHaveBeenCalledWith("list_workspace_run_catalog", {
      p_workspace_id: "workspace-1",
      p_run_id: id,
      p_limit: 1,
    });
    expect(view.container.querySelector(`[data-run-id="${id}"]`)?.textContent).toMatch(
      /Attempt\s*3/,
    );
  });
  it("cancels a queued rejected-stage rerun through the run fallback", async () => {
    const queued = run(1, {
      stageId: "build",
      stageName: "Build",
      status: "queued",
      isActive: true,
      isTerminal: false,
      canCancel: true,
      startedAt: null,
      finishedAt: null,
    });
    const canceled = {
      ...queued,
      status: "canceled",
      isActive: false,
      isTerminal: true,
      canCancel: false,
    };
    const fetchMock = vi.fn(async () => Response.json({ canceled: true, run: canceled }));
    vi.stubGlobal("fetch", fetchMock);
    const fake = fakeSupabase();
    const props = {
      initialData: data([queued]),
      presentation: {
        currentStage: { id: "build", name: "Build", phaseStatus: "rejected" as const },
        stopControl: undefined,
      },
      session: { archivedAt: null, id: "session-1", workspaceId: "workspace-1" },
      supabase: fake.supabase,
      workspaceSlug: "acme",
    };
    const view = render(<SessionWalliePanel {...props} />);
    expect(screen.getByRole("button", { name: "Stop run" })).toBeTruthy();
    view.rerender(
      <SessionWalliePanel {...props} presentation={{ ...props.presentation, stopControl: null }} />,
    );
    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
    view.rerender(<SessionWalliePanel {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await screen.findByText("Canceled");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-runs/run-1/cancel",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("keeps the completed stage in history while the current stage waits for its first run", () => {
    const fake = fakeSupabase();
    const presentation = {
      currentStage: { id: "build", name: "Build", phaseStatus: "in_progress" as const },
      stopControl: <button>Stop run</button>,
    };
    const view = render(
      <SessionActivityPresentationProvider value={presentation}>
        <SessionWalliePanel
          initialData={data([run(1, { stageId: "plan", stageName: "Plan" })])}
          presentation={presentation}
          session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
          supabase={fake.supabase}
          workspaceSlug="acme"
        />
      </SessionActivityPresentationProvider>,
    );
    expect(screen.getByRole("heading", { name: "Build run" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop run" })).toBeTruthy();
    expect(screen.getByText("Waiting for this stage’s run to start.")).toBeTruthy();
    expect(view.container.querySelector('[aria-label="Current Wallie run"]')).toBeNull();
    expect(view.container.querySelector('[data-run-id="run-1"]')?.closest("details")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Plan run Attempt 1\b/ }).getAttribute("aria-expanded"),
    ).toBe("false");
    expect(fake.messageQueries).toEqual([]);
  });

  it("bounds the initial DOM/channels, lazily caches one expanded run, and pages explicitly", async () => {
    const initialRuns = Array.from({ length: 20 }, (_, index) => run(index + 1));
    const olderRuns = Array.from({ length: 20 }, (_, index) => run(index + 21));
    const fake = fakeSupabase({
      "run-1": [workerNote("run-1", "Cached message")],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const payload = url.includes("?")
          ? { nextCursor: null, runs: olderRuns }
          : { nextCursor: data(initialRuns, true).nextRunCursor, runs: initialRuns };
        return new Response(JSON.stringify(payload), { status: 200 });
      }),
    );

    const view = panel(data(initialRuns, true), fake.supabase);

    expect(view.container.querySelectorAll("[data-run-id]")).toHaveLength(20);
    expect(fake.activeChannels.size).toBe(0);
    expect(
      view.container.querySelector('[data-run-id="run-1"] button')?.getAttribute("aria-expanded"),
    ).toBe("false");

    await waitFor(() => expect(fake.messageQueries.length).toBeGreaterThanOrEqual(1));
    expect(fake.messageQueries[0]).toBe("run-1");
    expect(screen.queryByText("Cached message")).toBeNull();
    fireEvent.click(view.container.querySelector('[data-run-id="run-1"] button[aria-expanded]')!);
    await screen.findByText("Cached message");

    await act(async () => idleCallback?.());
    expect(fake.activeChannels.size).toBe(2);

    fireEvent.click(view.container.querySelector('[data-run-id="run-2"] button[aria-expanded]')!);
    // Expanding an older run keeps a second message channel for the summary run
    // so current-activity copy stays live without forcing disclosure back open.
    await waitFor(() => expect(fake.activeChannels.size).toBe(3));
    expect(
      view.container.querySelector('[data-run-id="run-1"] button')?.getAttribute("aria-expanded"),
    ).toBe("false");

    fireEvent.click(view.container.querySelector('[data-run-id="run-1"] button[aria-expanded]')!);
    expect(screen.getByText("Cached message")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    await waitFor(() => expect(view.container.querySelectorAll("[data-run-id]")).toHaveLength(40));
    expect(fake.activeChannels.size).toBeLessThanOrEqual(3);
    // Agent activity is read for the summary run's live status only; an older
    // run's activity is its transcript.
    expect(new Set(fake.messageQueries)).toEqual(new Set(["run-1"]));
  });

  it("reconciles every subscribe/reconnect without duplicating run ids", async () => {
    const initialRun = run(1);
    const fake = fakeSupabase();
    let reconciled: WallieRun = { ...initialRun, status: "error" };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [reconciled] }), { status: 200 }),
      ),
    );
    const view = panel(data([initialRun]), fake.supabase);

    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => sessionChannel?.statusCallback?.("SUBSCRIBED"));
    await screen.findAllByText("Failed");

    reconciled = { ...initialRun, status: "success" };
    await act(async () => sessionChannel?.statusCallback?.("SUBSCRIBED"));
    await screen.findAllByText("Completed");
    expect(view.container.querySelectorAll('[data-run-id="run-1"]')).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["unmount", "pagehide"])("ignores canceled message reads after %s", async (departure) => {
    const fake = fakeSupabase();
    let finish!: (value: { data: null; error: { message: string } }) => void;
    const pending = new Promise<{ data: null; error: { message: string } }>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(fake.supabase, "from").mockReturnValue({
      select: () => ({
        eq: () => ({ order: () => ({ limit: () => ({ abortSignal: () => pending }) }) }),
      }),
    } as never);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = panel(data([run(1)]), fake.supabase);
    if (departure === "unmount") view.unmount();
    else act(() => window.dispatchEvent(new Event("pagehide")));
    await act(async () => finish({ data: null, error: { message: "cancelled" } }));
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it.each(["unmount", "pagehide"])("ignores canceled history reads after %s", async (departure) => {
    const fake = fakeSupabase();
    let reject!: (error: Error) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((_resolve, fail) => {
            reject = fail;
          }),
      ),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = panel(data([run(1)]), fake.supabase);
    await act(async () => idleCallback?.());
    const channel = fake.channels.find((item) => item.name.startsWith("wallie-runs:"));
    act(() => channel?.statusCallback?.("SUBSCRIBED"));
    await settleRecovery();
    if (departure === "unmount") view.unmount();
    else act(() => window.dispatchEvent(new Event("pagehide")));
    await act(async () => reject(new TypeError("Failed to fetch")));
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("coalesces recovery reads and preserves pagination loaded before refreshed props", async () => {
    const first = Array.from({ length: 20 }, (_, index) => run(index + 1));
    const older = Array.from({ length: 20 }, (_, index) => run(index + 21));
    const cursor = { createdAt: older.at(-1)!.createdAt, id: older.at(-1)!.id };
    const fake = fakeSupabase();
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ runs: older, nextCursor: cursor })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const view = panel(data(first, true), fake.supabase);
    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-40"]')).not.toBeNull(),
    );
    fireEvent.click(view.container.querySelector('[data-run-id="run-21"] button[aria-expanded]')!);
    view.rerender(
      <SessionWalliePanel
        initialData={data([...first], true)}
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );
    expect(
      view.container
        .querySelector('[data-run-id="run-21"] button[aria-expanded]')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(view.container.querySelector('[data-run-id="run-40"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining(`id=${cursor.id}`)),
    );
  });

  it("discards older-run pages that resolve after session navigation", async () => {
    const sessionOneRun = run(1);
    const sessionTwoRun = run(2, { stageName: "Session two only" });
    const leakedOlderRun = run(99, { stageName: "Leaked older run" });
    const fake = fakeSupabase();
    let resolveOlder!: (value: Response) => void;
    const olderPromise = new Promise<Response>((resolve) => {
      resolveOlder = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("createdAt=")) {
          return olderPromise;
        }

        return Promise.resolve(
          new Response(JSON.stringify({ nextCursor: null, runs: [sessionTwoRun] }), {
            status: 200,
          }),
        );
      }),
    );

    const view = render(
      <SessionWalliePanel
        initialData={data([sessionOneRun], true)}
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    view.rerender(
      <SessionWalliePanel
        initialData={data([sessionTwoRun])}
        session={{ archivedAt: null, id: "session-2", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    await act(async () => {
      resolveOlder(
        new Response(JSON.stringify({ nextCursor: null, runs: [leakedOlderRun] }), {
          status: 200,
        }),
      );
    });

    expect(view.container.querySelector('[data-run-id="run-99"]')).toBeNull();
    expect(view.container.querySelector('[data-run-id="run-2"]')).not.toBeNull();
    expect(screen.queryByText("Leaked older run")).toBeNull();
    expect(screen.getByText("Session two only run")).not.toBeNull();
  });

  it("can regenerate an ambiguous legacy review through the current successful run", async () => {
    const fake = fakeSupabase();
    const freshRun = run(0, {
      id: "run-fresh-review",
      stageId: "build",
      status: "queued",
      isActive: true,
      isTerminal: false,
      finishedAt: null,
    });
    const fetchMock = vi.fn(async () =>
      Response.json({ created: true, jobId: "queued-job", processScheduled: true, run: freshRun }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <SessionWalliePanel
        initialData={data([run(1, { stageId: "build" })])}
        presentation={{
          currentStage: { id: "build", name: "Build", phaseStatus: "awaiting_review" },
          stopControl: null,
        }}
        reviewIdentityUnavailable
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Retry (Build|Plan)/ }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/agent-runs/run-1/retry",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ workspaceId: "workspace-1" }),
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Retry (Build|Plan)/ })).toBeNull(),
    );
  });

  it.each([
    { unavailable: false, archivedAt: null, active: false, stageId: "build" },
    { unavailable: true, archivedAt: "2026-07-18T14:00:00.000Z", active: false, stageId: "build" },
    { unavailable: true, archivedAt: null, active: true, stageId: "build" },
    { unavailable: true, archivedAt: null, active: false, stageId: "plan" },
  ])("does not offer legacy recovery outside an eligible current review (%j)", (input) => {
    const fake = fakeSupabase();
    render(
      <SessionWalliePanel
        initialData={data([
          run(1, {
            stageId: input.stageId,
            isActive: input.active,
            status: input.active ? "queued" : "success",
            isTerminal: !input.active,
          }),
        ])}
        presentation={{
          currentStage: { id: "build", name: "Build", phaseStatus: "awaiting_review" },
          stopControl: null,
        }}
        reviewIdentityUnavailable={input.unavailable}
        session={{ archivedAt: input.archivedAt, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );
    expect(screen.queryByRole("button", { name: /Retry (Build|Plan)/ })).toBeNull();
  });

  it("retries the selected paginated row and inserts the returned run without refresh", async () => {
    const initialRun = run(1, { stageId: "build" });
    const olderRun = run(21, { canRetry: true, status: "error", stageId: "plan" });
    const retriedRun = run(0, {
      canCancel: true,
      createdAt: "2026-07-18T13:30:00.000Z",
      finishedAt: null,
      id: "run-retry",
      isActive: true,
      isTerminal: false,
      stageName: "Retried stage",
      status: "queued",
    });
    const fake = fakeSupabase();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            created: true,
            jobId: "queued-job",
            processScheduled: true,
            run: retriedRun,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ nextCursor: null, runs: [olderRun] }), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = panel(data([initialRun], true), fake.supabase, {
      currentStage: { id: "build", name: "Build", phaseStatus: "rejected" },
      stopControl: undefined,
    });

    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-21"]')).not.toBeNull(),
    );
    const olderArticle = view.container.querySelector('[data-run-id="run-21"]');
    expect(
      within(olderArticle as HTMLElement).queryByRole("button", { name: /Retry (Build|Plan)/ }),
    ).toBeNull();
    fireEvent.click(within(olderArticle as HTMLElement).getByRole("button", { expanded: false }));
    fireEvent.click(
      within(olderArticle as HTMLElement).getByRole("button", { name: "Retry Build" }),
    );

    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-retry"]')).not.toBeNull(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-runs/run-21/retry",
      expect.objectContaining({ method: "POST" }),
    );
    expect(view.container.querySelectorAll('[data-run-id="run-21"]')).toHaveLength(1);
  });

  it("acknowledges accepted work without a run and refreshes without inventing an attempt", async () => {
    const initialRun = run(1, { canRetry: true, status: "error", stageId: "stage-build" });
    const fake = fakeSupabase();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            code: "active_job",
            created: false,
            jobId: "job-existing",
            processScheduled: false,
            run: null,
          }),
          { status: 202 },
        );
      }
      return new Response(JSON.stringify({ nextCursor: null, runs: [initialRun] }), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = panel(data([initialRun]), fake.supabase, {
      currentStage: { id: "stage-build", name: "Build", phaseStatus: "rejected" },
      stopControl: undefined,
    });
    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => sessionChannel?.statusCallback?.("SUBSCRIBED"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const initialRefreshes = fetchMock.mock.calls.filter(
      ([, init]) => init?.method !== "POST",
    ).length;

    fireEvent.click(screen.getByRole("button", { name: /Retry (Build|Plan)/ }));

    await waitFor(() =>
      expect(
        screen.getByText("Wallie already has queued or running work for this session."),
      ).not.toBeNull(),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST").length,
      ).toBeGreaterThan(initialRefreshes),
    );
    expect(view.container.querySelectorAll("[data-run-id]")).toHaveLength(1);
    expect(view.container.querySelector('[data-run-id="run-1"]')).not.toBeNull();

    await act(async () => {
      sessionChannel?.changeCallback?.({
        eventType: "INSERT",
        new: {
          created_at: "2026-07-18T13:30:00.000Z",
          finished_at: null,
          id: "run-worker-created",
          last_activity_at: "2026-07-18T13:30:00.000Z",
          model_name: "gpt-5",
          model_provider: "codex",
          run_type: "code",
          sandbox_id: null,
          sandbox_provider: null,
          stage_id: "stage-build",
          stage_name: "Build",
          stage_slug: "build",
          started_at: "2026-07-18T13:30:00.000Z",
          status: "running",
          triggered_by_member_id: null,
          updated_at: "2026-07-18T13:30:00.000Z",
        },
      });
    });
    const workerRun = view.container.querySelector(
      '[data-run-id="run-worker-created"]',
    ) as HTMLElement;
    expect(workerRun).not.toBeNull();
    expect(view.container.querySelectorAll("[data-run-id]")).toHaveLength(2);
    fireEvent.click(workerRun.querySelector("button[aria-expanded]")!);
    expect(within(workerRun).getByText("Attempt 2")).not.toBeNull();
  });

  it("updates the pagination cursor when reconcile returns a newer first page", async () => {
    const initialRuns = Array.from({ length: 20 }, (_, index) => run(index + 21));
    const reconciledRuns = Array.from({ length: 20 }, (_, index) => run(index + 1));
    const reconciledCursor = {
      createdAt: reconciledRuns.at(-1)!.createdAt,
      id: reconciledRuns.at(-1)!.id,
    };
    const gapPage = [run(41)];
    const fake = fakeSupabase();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("createdAt=")) {
        return new Response(JSON.stringify({ nextCursor: null, runs: gapPage }), { status: 200 });
      }
      return new Response(JSON.stringify({ nextCursor: reconciledCursor, runs: reconciledRuns }), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = panel(data(initialRuns, true), fake.supabase);

    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => sessionChannel?.statusCallback?.("SUBSCRIBED"));
    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-1"]')).not.toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-41"]')).not.toBeNull(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        `createdAt=${encodeURIComponent(reconciledCursor.createdAt)}&id=${reconciledCursor.id}`,
      ),
    );
  });

  it("hydrates requesters for realtime runs using workspace members outside the first page", async () => {
    const initialRun = run(1);
    const fake = fakeSupabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [initialRun] }), { status: 200 }),
      ),
    );
    const view = panel(
      data([initialRun], false, { workspaceMembers: [offlineMember] }),
      fake.supabase,
    );

    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => {
      sessionChannel?.changeCallback?.({
        eventType: "INSERT",
        new: {
          created_at: "2026-07-18T14:00:00.000Z",
          finished_at: null,
          id: "run-new",
          last_activity_at: "2026-07-18T14:00:00.000Z",
          model_name: "gpt-5",
          model_provider: "codex",
          run_type: "code",
          sandbox_id: null,
          sandbox_provider: null,
          stage_id: null,
          stage_name: "Build",
          stage_slug: "build",
          started_at: "2026-07-18T14:00:00.000Z",
          status: "queued",
          triggered_by_member_id: offlineMember.id,
          updated_at: "2026-07-18T14:00:00.000Z",
        },
      });
    });

    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-new"]')).not.toBeNull(),
    );
    fireEvent.click(view.container.querySelector('[data-run-id="run-new"] button[aria-expanded]')!);
    expect(screen.getByText("Riley Offline", { selector: "dd" })).not.toBeNull();
  });

  it("cancels the selected paginated row in place without a route refresh", async () => {
    const initialRun = run(1);
    const olderRun = run(21, {
      canCancel: true,
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      status: "running",
    });
    const canceledRun = {
      ...olderRun,
      canCancel: false,
      finishedAt: "2026-07-18T13:01:00.000Z",
      isActive: false,
      isTerminal: true,
      status: "canceled" as const,
    };
    const fake = fakeSupabase();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ canceled: true, run: canceledRun }), { status: 200 });
      }
      return new Response(JSON.stringify({ nextCursor: null, runs: [olderRun] }), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = panel(data([initialRun], true), fake.supabase);

    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    await waitFor(() =>
      expect(view.container.querySelector('[data-run-id="run-21"]')).not.toBeNull(),
    );
    const olderArticle = view.container.querySelector('[data-run-id="run-21"]') as HTMLElement;
    fireEvent.click(within(olderArticle).getByRole("button", { name: "Stop run" }));

    await waitFor(() => {
      const updatedArticle = view.container.querySelector('[data-run-id="run-21"]');
      expect(updatedArticle).not.toBeNull();
      expect(within(updatedArticle as HTMLElement).getByText("Canceled")).not.toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-runs/run-21/cancel",
      expect.objectContaining({ method: "POST" }),
    );
    expect(view.container.querySelectorAll('[data-run-id="run-21"]')).toHaveLength(1);
  });
});

describe("SessionWalliePanel activity states", () => {
  it("uses only the exact capture attempt, preserves sequence order, and clears expired activity on refresh", async () => {
    const current = run(1, {
      captureAttemptCount: 2,
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      status: "running",
    });
    const firstEvent = {
      ...activityEvent(
        current.id,
        1,
        "text",
        { text: "First canonical event" },
        "2026-07-18T13:02:00.000Z",
      ),
      attempt_count: 2,
    };
    const secondEvent = {
      ...activityEvent(
        current.id,
        2,
        "text",
        { text: "Second canonical event" },
        "2026-07-18T13:01:00.000Z",
      ),
      attempt_count: 2,
    };
    const diagnostic = {
      agent_run_id: current.id,
      created_at: "2026-07-18T12:58:00.000Z",
      id: "diagnostic",
      kind: "worker_progress",
      message_md: "Worker prepared the sandbox",
    };
    const obsolete = { ...diagnostic, id: "old", kind: "text", message_md: "Legacy projection" };
    const otherAttempt = activityEvent(current.id, 5, "text", { text: "Other capture attempt" });
    const rows: ActivityRows = {
      [current.id]: [secondEvent, obsolete, otherAttempt, diagnostic, firstEvent],
    };
    const fake = fakeSupabase(rows);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ nextCursor: null, runs: [current] }))),
    );
    panel(data([current]), fake.supabase);
    // The latest update follows sequence, not the clock: event 2 was stamped earlier.
    await screen.findByText("Second canonical event");
    expect(screen.queryByText("First canonical event")).toBeNull();

    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    const channel = fake.channels.find((entry) =>
      entry.name.startsWith("wallie-summary-messages:"),
    );
    expect(channel).toBeDefined();
    await act(async () => {
      const receive = channel?.changeCallbacks.get("agent_run_events");
      receive?.({ eventType: "INSERT", new: otherAttempt });
      receive?.({ eventType: "INSERT", new: secondEvent });
      receive?.({
        eventType: "INSERT",
        new: { ...secondEvent, sequence: 3, payload: { text: "Live canonical event" } },
      });
    });
    expect(screen.getByText("Live canonical event")).toBeTruthy();
    expect(screen.queryByText("Other capture attempt")).toBeNull();
    expect(screen.queryByText("Second canonical event")).toBeNull();

    rows[current.id] = [diagnostic, obsolete];
    await act(async () => channel?.statusCallback?.("CHANNEL_ERROR"));
    await act(async () => channel?.statusCallback?.("SUBSCRIBED"));
    await settleRecovery();
    expect(screen.getByText("Worker prepared the sandbox")).toBeTruthy();
    expect(screen.queryByText("Live canonical event")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "View transcript", expanded: false }));
    const notes = within(screen.getByRole("list", { name: "Wallie notes" })).getAllByRole(
      "listitem",
    );
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toContain("Worker prepared the sandbox");
    expect(screen.queryByText("Legacy projection")).toBeNull();
  });

  it("announces disconnect and restore while preserving run history", async () => {
    const initialRun = run(1, {
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      lastActivityAt: "2026-07-18T12:55:00.000Z",
      messages: [
        {
          createdAt: "2026-07-18T12:01:00.000Z",
          id: "msg-1",
          kind: "progress",
          messageMd: "Cloning repository",
        },
      ],
      status: "running",
    });
    const fake = fakeSupabase({
      "run-1": [
        activityEvent(
          "run-1",
          1,
          "progress",
          { text: "Cloning repository" },
          "2026-07-18T12:01:00.000Z",
        ),
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [initialRun] }), { status: 200 }),
      ),
    );
    const view = render(
      <SessionWalliePanel
        initialData={data([initialRun], false, { loadedMessageRunIds: ["run-1"] })}
        initialNow="2026-07-18T12:56:00.000Z"
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    expect(screen.getAllByText("Cloning repository").length).toBeGreaterThan(0);
    expect(screen.queryByText("Connecting…")).toBeNull();

    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    expect(screen.queryByText("Reconnecting to live updates…")).toBeNull();

    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => sessionChannel?.statusCallback?.("CHANNEL_ERROR"));
    expect(screen.getAllByText("Reconnecting to live updates…").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cloning repository").length).toBeGreaterThan(0);

    await subscribeChannels(fake, (name) => name.startsWith("wallie-runs:"));
    expect(screen.getAllByText("Live updates restored").length).toBeGreaterThan(0);
    expect(view.container.querySelectorAll('[data-run-id="run-1"]')).toHaveLength(1);
  });

  it("keeps disclosure stable when realtime updates arrive on another run", async () => {
    const latest = run(1, { stageName: "Latest" });
    const older = run(2, { stageName: "Older" });
    const fake = fakeSupabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [latest, older] }), {
            status: 200,
          }),
      ),
    );
    const view = panel(data([latest, older]), fake.supabase);

    fireEvent.click(view.container.querySelector('[data-run-id="run-2"] button[aria-expanded]')!);
    expect(
      view.container.querySelector('[data-run-id="run-2"] button')?.getAttribute("aria-expanded"),
    ).toBe("true");

    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => {
      sessionChannel?.changeCallback?.({
        eventType: "UPDATE",
        new: {
          created_at: latest.createdAt,
          finished_at: latest.finishedAt,
          id: latest.id,
          last_activity_at: latest.lastActivityAt,
          model_name: latest.modelName,
          model_provider: latest.modelProvider,
          run_type: latest.runType,
          sandbox_id: null,
          sandbox_provider: null,
          stage_id: latest.stageId,
          stage_name: latest.stageName,
          stage_slug: latest.stageSlug,
          started_at: latest.startedAt,
          status: "success",
          triggered_by_member_id: null,
          updated_at: "2026-07-18T13:05:00.000Z",
        },
      });
    });

    expect(
      view.container.querySelector('[data-run-id="run-2"] button')?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      view.container.querySelector('[data-run-id="run-1"] button')?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("keeps the summary’s activity when a notes-only read for the same run lands late", async () => {
    const latest = run(1, { stageName: "Latest" });
    const older = run(2, { stageName: "Older" });
    let release = () => {};
    let held = false;
    const fake = fakeSupabase(
      {
        [older.id]: [
          activityEvent(older.id, 1, "text", { text: "Agent activity" }),
          workerNote(older.id, "Worker prepared the sandbox"),
        ],
      },
      (table, runId) => {
        // Hold only the history card's read, which asks for Wallie's notes alone.
        if (held || table !== "agent_run_messages" || runId !== older.id) return undefined;
        held = true;
        return new Promise<void>((resolve) => (release = resolve));
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ nextCursor: null, runs: [latest, older] }))),
    );
    const view = panel(data([latest, older]), fake.supabase);
    fireEvent.click(view.container.querySelector('[data-run-id="run-2"] button[aria-expanded]')!);
    await waitFor(() => expect(held).toBe(true));

    // The run resumes, so it becomes the summary run while that read is still out.
    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => {
      sessionChannel?.changeCallback?.({
        eventType: "UPDATE",
        new: {
          attempt_count: 1,
          created_at: older.createdAt,
          finished_at: null,
          id: older.id,
          last_activity_at: older.lastActivityAt,
          model_name: older.modelName,
          model_provider: older.modelProvider,
          run_type: older.runType,
          sandbox_id: null,
          sandbox_provider: null,
          stage_id: older.stageId,
          stage_name: older.stageName,
          stage_slug: older.stageSlug,
          started_at: older.startedAt,
          status: "running",
          triggered_by_member_id: null,
          updated_at: "2026-07-18T13:05:00.000Z",
        },
      });
    });
    // The summary previews its latest activity only while the card is closed.
    fireEvent.click(
      view.container.querySelector('[data-run-id="run-2"] button[aria-expanded="true"]')!,
    );
    await screen.findByText("Agent activity");

    await act(async () => release());
    await settleRecovery();
    expect(screen.getByText("Agent activity")).toBeTruthy();
  });

  it("loads Wallie notes for a summary run that has no capture attempt yet", async () => {
    const waiting = run(1, {
      captureAttemptCount: null,
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      status: "queued",
    });
    const fake = fakeSupabase({ [waiting.id]: [workerNote(waiting.id, "Waiting for a sandbox")] });
    panel(data([waiting]), fake.supabase);
    fireEvent.click(screen.getByRole("button", { name: "View transcript", expanded: false }));
    const notes = await screen.findByRole("list", { name: "Wallie notes" });
    expect(notes.textContent).toContain("Waiting for a sandbox");
    // Activity belongs to an attempt, so there is none to read yet.
    expect(fake.messageQueries).toEqual([]);
  });

  it("renders retried attempt metadata in the active summary", () => {
    const retried = run(1, {
      attemptCount: 3,
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      lastActivityAt: "2026-07-18T12:55:00.000Z",
      status: "queued",
    });
    const fake = fakeSupabase();
    render(
      <SessionWalliePanel
        initialData={data([retried])}
        initialNow="2026-07-18T12:56:00.000Z"
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    expect(screen.getByText("Queued")).not.toBeNull();
    expect(screen.getByText("Attempt 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View transcript", expanded: false }));
    expect(screen.getByText("Attempt 3")).not.toBeNull();
  });

  it("marks the connection disconnected when the message channel fails", async () => {
    const initialRun = run(1, {
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      messages: [
        {
          createdAt: "2026-07-18T12:01:00.000Z",
          id: "msg-1",
          kind: "progress",
          messageMd: "Cloning repository",
        },
      ],
      status: "running",
    });
    const fake = fakeSupabase({
      "run-1": [activityEvent("run-1", 1, "progress", { text: "Cloning repository" })],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [initialRun] }), { status: 200 }),
      ),
    );
    render(
      <SessionWalliePanel
        initialData={data([initialRun], false, { loadedMessageRunIds: ["run-1"] })}
        initialNow="2026-07-18T12:56:00.000Z"
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    expect(screen.queryByText("Reconnecting to live updates…")).toBeNull();

    const messageChannel = fake.channels.find((channel) =>
      channel.name.startsWith("wallie-summary-messages:"),
    );
    await act(async () => messageChannel?.statusCallback?.("CHANNEL_ERROR"));
    expect(screen.getAllByText("Reconnecting to live updates…").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cloning repository").length).toBeGreaterThan(0);
  });

  it("scopes historical message failures to the expanded historical run", async () => {
    const active = run(1, {
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      stageName: "Active",
      status: "running",
    });
    const older = run(2, {
      stageName: "Older",
      status: "success",
    });
    const fake = fakeSupabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [active, older] }), {
            status: 200,
          }),
      ),
    );
    const view = panel(
      data([active, older], false, { loadedMessageRunIds: [active.id] }),
      fake.supabase,
    );

    fireEvent.click(view.container.querySelector('[data-run-id="run-2"] button[aria-expanded]')!);
    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    expect(screen.queryByText("Reconnecting to live updates…")).toBeNull();

    const expandedMessageChannel = fake.channels.find((channel) =>
      channel.name.startsWith("wallie-run-messages:run-2"),
    );
    await act(async () => expandedMessageChannel?.statusCallback?.("CHANNEL_ERROR"));
    expect(screen.getAllByText("Reconnecting to live updates…").length).toBeGreaterThan(0);

    const primary = view.container.querySelector("[data-wallie-summary]") as HTMLElement;
    expect(within(primary).queryByText("Reconnecting to live updates…")).toBeNull();
    await subscribeChannels(
      fake,
      (name) => name.startsWith("wallie-runs:") || name.startsWith("wallie-summary-messages:"),
    );
    expect(within(primary).queryByText("Reconnecting to live updates…")).toBeNull();

    await subscribeChannels(fake, (name) => name.startsWith("wallie-run-messages:run-2"));
    expect(screen.queryByText("Reconnecting to live updates…")).toBeNull();
  });

  it("does not resubscribe the summary channel when summary run messages upsert", async () => {
    const active = run(1, {
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      lastActivityAt: "2026-07-18T12:55:00.000Z",
      messages: [
        {
          createdAt: "2026-07-18T12:01:00.000Z",
          id: "msg-1",
          kind: "progress",
          messageMd: "Cloning repository",
        },
      ],
      stageName: "Active",
      status: "running",
    });
    const older = run(2, {
      stageName: "Older",
      status: "success",
    });
    const fake = fakeSupabase({
      "run-1": [activityEvent("run-1", 1, "progress", { text: "Cloning repository" })],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [active, older] }), {
            status: 200,
          }),
      ),
    );
    const view = render(
      <SessionWalliePanel
        initialData={data([active, older], false, { loadedMessageRunIds: [active.id] })}
        initialNow="2026-07-18T12:56:00.000Z"
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    fireEvent.click(view.container.querySelector('[data-run-id="run-2"] button[aria-expanded]')!);
    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    expect(screen.getAllByText("Cloning repository").length).toBeGreaterThan(0);

    const summaryChannels = () =>
      fake.channels.filter((channel) => channel.name.startsWith("wallie-summary-messages:"));
    expect(summaryChannels()).toHaveLength(1);
    const removeCallsBefore = (fake.supabase.removeChannel as ReturnType<typeof vi.fn>).mock.calls
      .length;

    await act(async () => {
      summaryChannels()[0]?.changeCallbacks.get("agent_run_events")?.({
        eventType: "INSERT",
        new: activityEvent(
          active.id,
          2,
          "progress",
          { text: "Installing dependencies" },
          "2026-07-18T12:02:00.000Z",
        ),
      });
    });

    expect(screen.getAllByText("Installing dependencies").length).toBeGreaterThan(0);
    expect(summaryChannels()).toHaveLength(1);
    expect((fake.supabase.removeChannel as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      removeCallsBefore,
    );
  });

  it("assigns the next stage attempt ordinal when a retry run is inserted live", async () => {
    const first = run(1, {
      attemptCount: 1,
      stageId: "stage-build",
      stageName: "Build",
      stageSlug: "build",
      status: "error",
      canRetry: true,
    });
    const fake = fakeSupabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ nextCursor: null, runs: [first] }), { status: 200 }),
      ),
    );
    const view = panel(data([first]), fake.supabase);

    await act(async () => idleCallback?.());
    const sessionChannel = fake.channels.find((channel) => channel.name.startsWith("wallie-runs:"));
    await act(async () => {
      sessionChannel?.changeCallback?.({
        eventType: "INSERT",
        new: {
          created_at: "2026-07-18T13:30:00.000Z",
          finished_at: null,
          id: "run-retry-live",
          last_activity_at: "2026-07-18T13:30:00.000Z",
          model_name: "gpt-5",
          model_provider: "codex",
          run_type: "code",
          sandbox_id: null,
          sandbox_provider: null,
          stage_id: "stage-build",
          stage_name: "Build",
          stage_slug: "implement",
          started_at: "2026-07-18T13:30:00.000Z",
          status: "queued",
          triggered_by_member_id: null,
          updated_at: "2026-07-18T13:30:00.000Z",
        },
      });
    });

    expect(view.container.querySelector('[data-run-id="run-retry-live"]')).not.toBeNull();
    fireEvent.click(
      view.container.querySelector('[data-run-id="run-retry-live"] button[aria-expanded]')!,
    );
    expect(
      within(
        view.container.querySelector('[data-run-id="run-retry-live"]') as HTMLElement,
      ).getByText("Attempt 2"),
    ).not.toBeNull();
  });

  it("copies each run's persisted branch and falls back only for legacy rows", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const current = run(1, {
      branchName: "wallie/build-session-1-job-new-attempt-2",
      sandboxId: "sandbox-new",
      stageSlug: "renamed-stage",
    });
    const prior = run(2, {
      branchName: "wallie/build-session-1-job-old-attempt-1",
      sandboxId: "sandbox-old",
      stageSlug: null,
    });
    const legacy = run(3, { sandboxId: "sandbox-legacy", stageSlug: "original-stage" });
    const fake = fakeSupabase();
    const view = render(
      <SessionWalliePanel
        initialData={data([current, prior, legacy])}
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    for (const [id, branch] of [
      ["run-1", current.branchName!],
      ["run-2", prior.branchName!],
      ["run-3", "wallie/original-stage-session-1"],
    ]) {
      const card = view.container.querySelector(`[data-run-id="${id}"]`) as HTMLElement;
      fireEvent.click(card.querySelector("button[aria-expanded]")!);
      fireEvent.click(within(card).getByText("Run details"));
      await user.click(within(card).getByRole("button", { name: /^Copy branch:/ }));
      expect(writeText).toHaveBeenLastCalledWith(branch);
    }
    writeText.mockRestore();
  });

  it("hides the derived branch when no sandbox was created", () => {
    const failed = run(1, {
      sandboxId: null,
      stageSlug: "build",
      status: "error",
    });
    const fake = fakeSupabase();
    const view = render(
      <SessionWalliePanel
        initialData={data([failed])}
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );

    fireEvent.click(view.container.querySelector('[data-run-id="run-1"] button[aria-expanded]')!);
    const details = view.container.querySelector('[data-run-id="run-1"] details');
    expect(details).not.toBeNull();
    fireEvent.click(within(details as HTMLElement).getByText("Run details"));
    expect(within(details as HTMLElement).queryByText("Branch")).toBeNull();
    expect(within(details as HTMLElement).getByText("Run ID")).not.toBeNull();
  });
});

describe("live update recovery regression", () => {
  it("keeps the primary subscription healthy through disclosure and delayed cleanup callbacks", async () => {
    const active = run(1, {
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      status: "running",
    });
    const older = run(2);
    const fake = fakeSupabase();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ nextCursor: null, runs: [active, older] }))),
    );
    const initial = data([active, older], false, { loadedMessageRunIds: [active.id] });
    const view = panel(initial, fake.supabase);
    await act(async () => idleCallback?.());
    await subscribeChannels(fake);
    const primary = fake.channels.find((channel) =>
      channel.name.startsWith("wallie-summary-messages:"),
    );
    const toggle = (id: string) =>
      fireEvent.click(view.container.querySelector(`[data-run-id="${id}"] button[aria-expanded]`)!);
    toggle(active.id);
    toggle(active.id);
    toggle(older.id);
    await subscribeChannels(fake);
    const retired = fake.channels.find((channel) =>
      channel.name.startsWith("wallie-run-messages:"),
    );
    toggle(older.id);
    await act(async () => {
      retired?.statusCallback?.("CHANNEL_ERROR");
      retired?.statusCallback?.("SUBSCRIBED");
      retired?.changeCallback?.({
        eventType: "INSERT",
        new: {
          agent_run_id: active.id,
          id: "stale",
          created_at: active.createdAt,
          kind: "text",
          message_md: "Obsolete callback",
        },
      });
    });
    view.rerender(
      <SessionWalliePanel
        initialData={{ ...initial, runs: [...initial.runs] }}
        session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
        supabase={fake.supabase}
        workspaceSlug="acme"
      />,
    );
    expect(fake.activeChannels.has(primary!)).toBe(true);
    expect(fake.activeChannels.size).toBe(2);
    expect(
      screen.queryByText(/Reconnecting|Live connection unavailable|Could not refresh/),
    ).toBeNull();
    expect(screen.queryByText("Obsolete callback")).toBeNull();
  });

  it("shows identical notices above and below, then discovers completion through the 10-second fallback", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    vi.setSystemTime(new Date("2026-07-18T13:00:00.000Z"));
    const active = run(1, {
      stageId: "build",
      stageName: "Build",
      finishedAt: null,
      isActive: true,
      isTerminal: false,
      status: "running",
    });
    let persisted = active;
    const messages: ActivityRows = {};
    const fake = fakeSupabase(messages);
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ nextCursor: null, runs: [persisted] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <SessionExecutionProvider>
        <SessionExecutionSummary
          sessionId="session-1"
          stageId="build"
          stageName="Build"
          phaseStatus="in_progress"
          archivedAt={null}
          initialNow="2026-07-18T13:00:00.000Z"
        />
        <SessionWalliePanel
          initialData={data([active])}
          session={{ archivedAt: null, id: "session-1", workspaceId: "workspace-1" }}
          supabase={fake.supabase}
          workspaceSlug="acme"
        />
      </SessionExecutionProvider>,
    );
    await act(async () => idleCallback?.());
    await act(async () => {
      for (const channel of fake.activeChannels) channel.statusCallback?.("SUBSCRIBED");
      await vi.advanceTimersByTimeAsync(200);
    });
    const channel = fake.channels.find((entry) => entry.name.startsWith("wallie-runs:"));
    await act(async () => channel?.statusCallback?.("CHANNEL_ERROR"));
    expect(screen.getAllByText("Reconnecting to live updates…")).toHaveLength(2);
    expect(screen.getAllByText("Working").length).toBeGreaterThan(0);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(
      screen.getAllByText("Live connection unavailable. Refreshing every 10 seconds."),
    ).toHaveLength(2);
    persisted = {
      ...active,
      status: "success",
      isActive: false,
      isTerminal: true,
      finishedAt: "2026-07-18T13:02:00.000Z",
      updatedAt: "2026-07-18T13:02:00.000Z",
    };
    messages[active.id] = [workerNote(active.id, "Saved during the outage", "worker_completion")];
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText("Completed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View transcript", expanded: false }));
    expect(screen.getByText("Saved during the outage")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
