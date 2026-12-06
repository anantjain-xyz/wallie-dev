// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  executionStateLabel,
  SessionExecutionProvider,
  usePublishExecution,
  usePublishExecutionUnavailable,
  useStageExecution,
} from "./execution-summary";
import { SessionExecutionSummary } from "./session-execution-summary";
import { SessionStageStatus } from "./session-stage-status";
import type { WallieRun } from "@/features/wallie/types";

const now = "2026-09-04T12:00:00Z";
const run: WallieRun = {
  attemptCount: 1,
  branchName: null,
  canCancel: true,
  canRetry: false,
  createdAt: now,
  finishedAt: null,
  id: "run",
  isActive: true,
  isTerminal: false,
  lastActivityAt: now,
  messages: [],
  modelName: "model",
  modelProvider: "provider",
  requestedByMember: null,
  requestedByMemberId: null,
  runType: "project",
  sandboxId: null,
  sandboxProvider: null,
  startedAt: null,
  stageId: "stage",
  stageName: "Custom stage",
  stageSlug: "custom",
  status: "queued",
  updatedAt: now,
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalCostUsd: null,
    tokenProvenance: "unavailable",
    costProvenance: "unavailable",
    finalized: false,
  },
};
const snapshot = { sessionId: "session", run, connection: "live" as const, stalled: false };
function Publisher({
  value = run,
  disconnected = false,
}: {
  value?: WallieRun;
  disconnected?: boolean;
}) {
  usePublishExecution({
    sessionId: "session",
    run: value,
    connection: disconnected ? "reconnecting" : "live",
    nowMs: Date.parse(now),
    stallTimeoutMs: 60000,
  });
  return null;
}
function Unavailable() {
  usePublishExecutionUnavailable();
  return null;
}
const props = {
  sessionId: "session",
  stageId: "stage",
  stageName: "Custom stage",
  phaseStatus: "in_progress" as const,
  archivedAt: null,
  initialNow: now,
};
afterEach(cleanup);
describe("execution summary", () => {
  it("keeps authoritative review state separate from run and transport state", () => {
    expect(
      executionStateLabel("awaiting_review", { ...snapshot, connection: "reconnecting" }, "stage"),
    ).toBe("Ready for your review");
    expect(executionStateLabel("in_progress", snapshot, "stage")).toBe("Queued");
    expect(executionStateLabel("in_progress", snapshot, "other-stage")).toBe("Waiting for a run");
    expect(
      executionStateLabel(
        "in_progress",
        { ...snapshot, run: { ...run, status: "success", isActive: false } },
        "stage",
      ),
    ).toBe("Publishing pull request…");
    expect(
      executionStateLabel(
        "in_progress",
        { ...snapshot, run: { ...run, status: "running" }, stalled: true },
        "stage",
      ),
    ).toBe("No recent activity");
  });
  it("describes cancellation without implying requested changes or ongoing work", () => {
    render(
      <SessionExecutionProvider>
        <Publisher value={{ ...run, status: "canceled", isActive: false }} disconnected />
        <SessionExecutionSummary {...props} phaseStatus="rejected" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Run canceled")).toBeTruthy();
    expect(screen.getByText("Reconnecting to live updates…")).toBeTruthy();
    expect(screen.queryByText(/may still be progressing/)).toBeNull();
  });
  it("keeps review-ready disconnect copy neutral even if history lags", () => {
    render(
      <SessionExecutionProvider>
        <Publisher disconnected />
        <SessionExecutionSummary {...props} phaseStatus="awaiting_review" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Ready for your review")).toBeTruthy();
    expect(screen.getByText("Reconnecting to live updates…")).toBeTruthy();
  });

  it("shows an active rerun while the session still has rejected status", () => {
    expect(executionStateLabel("rejected", snapshot, "stage")).toBe("Queued");
    expect(
      executionStateLabel("rejected", { ...snapshot, run: { ...run, status: "running" } }, "stage"),
    ).toBe("Run in progress");
    render(
      <SessionExecutionProvider>
        <Publisher />
        <SessionExecutionSummary {...props} phaseStatus="rejected" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Queued")).toBeTruthy();
    expect(screen.getByText("The worker has not started this run yet.")).toBeTruthy();
    expect(screen.queryByText(/trying again/)).toBeNull();
  });

  it("shows live startup progress above the artifact", () => {
    render(
      <SessionExecutionProvider>
        <Publisher
          value={{
            ...run,
            status: "running",
            messages: [
              {
                id: "progress-1",
                kind: "progress",
                messageMd: "Preparing sandbox and repository…",
                createdAt: run.createdAt,
              },
            ],
          }}
        />
        <SessionExecutionSummary {...props} />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Preparing sandbox and repository…")).toBeTruthy();
  });

  it("updates from existing live history and preserves the last known state on disconnect", () => {
    const view = render(
      <SessionExecutionProvider>
        <Publisher />
        <SessionExecutionSummary {...props} />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Queued")).toBeTruthy();
    expect(screen.getByText("The worker has not started this run yet.")).toBeTruthy();
    view.rerender(
      <SessionExecutionProvider>
        <Publisher value={{ ...run, status: "running" }} disconnected />
        <SessionExecutionSummary {...props} />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Run in progress")).toBeTruthy();
    expect(screen.getByText(/Reconnecting to live updates/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "View run history" }).getAttribute("href")).toBe(
      "#session-runs-heading",
    );
  });
  it("replaces loading with a truthful error and recovers when history mounts", () => {
    const view = render(
      <SessionExecutionProvider>
        <Unavailable />
        <SessionExecutionSummary {...props} />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Run status unavailable")).toBeTruthy();
    view.rerender(
      <SessionExecutionProvider>
        <Publisher />
        <SessionExecutionSummary {...props} />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Queued")).toBeTruthy();
    view.rerender(
      <SessionExecutionProvider>
        <Publisher />
        <SessionExecutionSummary {...props} archivedAt={now} />
      </SessionExecutionProvider>,
    );
    expect(screen.queryByRole("region", { name: "Current execution" })).toBeNull();
  });
});

it("skips the initial run publication and activity refreshes but animates subsequent state changes", () => {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const view = (
    value: WallieRun,
    phaseStatus: "in_progress" | "awaiting_review" = "in_progress",
  ) => (
    <SessionExecutionProvider>
      <Publisher value={value} />
      <SessionExecutionSummary {...props} phaseStatus={phaseStatus} />
    </SessionExecutionProvider>
  );
  try {
    const result = render(view(run));
    expect(screen.getByText("Custom stage · Queued")).toBeTruthy();
    expect(animate).not.toHaveBeenCalled();
    const running = { ...run, status: "running" as const };
    result.rerender(view(running));
    expect(screen.getByText("Custom stage · Run in progress")).toBeTruthy();
    expect(animate).toHaveBeenCalledOnce();
    result.rerender(view({ ...running, lastActivityAt: "2026-09-04T12:00:01Z" }));
    expect(animate).toHaveBeenCalledOnce();
    result.rerender(view(running, "awaiting_review"));
    expect(animate).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
    if (descriptor) Object.defineProperty(HTMLElement.prototype, "animate", descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it("shares execution with the timeline without regressing to delayed history or another session", () => {
  const queued = {
    ...run,
    id: "rerun",
    createdAt: "2026-09-04T12:01:00Z",
    updatedAt: "2026-09-04T12:01:00Z",
  };
  function Reader({ sessionId = "session" }: { sessionId?: string }) {
    return <output>{useStageExecution(sessionId, queued)?.status}</output>;
  }
  const view = render(
    <SessionExecutionProvider>
      <Reader />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("queued");
  view.rerender(
    <SessionExecutionProvider>
      <Publisher value={{ ...run, status: "error" }} />
      <Reader />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("queued");
  view.rerender(
    <SessionExecutionProvider>
      <Publisher value={{ ...queued, status: "started", updatedAt: "2026-09-04T12:02:00Z" }} />
      <Reader />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("started");
  view.rerender(
    <SessionExecutionProvider>
      <Publisher value={{ ...queued, status: "running", updatedAt: "2026-09-04T12:03:00Z" }} />
      <Reader />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("running");
  view.rerender(
    <SessionExecutionProvider>
      <Publisher value={{ ...queued, status: "error", updatedAt: "2026-09-04T12:04:00Z" }} />
      <Reader />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("error");
  view.rerender(
    <SessionExecutionProvider>
      <Unavailable />
      <Reader />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("error");
  view.rerender(
    <SessionExecutionProvider>
      <Publisher value={{ ...queued, status: "error", updatedAt: "2026-09-04T12:04:00Z" }} />
      <Reader sessionId="other-session" />
    </SessionExecutionProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("queued");
});

describe("stage status", () => {
  const statusProps = {
    sessionId: "session",
    stageId: "stage",
    stageName: "Custom stage",
  };

  it("leads an active run with an explicit no-action state", () => {
    const view = render(
      <SessionExecutionProvider>
        <Publisher />
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    const region = screen.getByRole("region", { name: "Stage status" });
    expect(within(region).getByRole("status").textContent).toBe("Custom stage · Queued");
    expect(region.textContent).toContain(
      "No action needed. The worker hasn’t started this run yet.",
    );
    view.rerender(
      <SessionExecutionProvider>
        <Publisher value={{ ...run, status: "running" }} />
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    expect(within(region).getByRole("status").textContent).toBe("Custom stage · Run in progress");
    expect(region.textContent).toContain(
      "No action needed. The Custom stage artifact will appear here when the run finishes.",
    );
    // Transport state and timing stay on the run card.
    expect(region.textContent).not.toMatch(/Elapsed|Live connection|Reconnecting/);
  });

  it("says changes were requested and quotes the latest feedback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ latestFeedback: { createdAt: now, text: "Add a test.", version: 1 } }),
      ),
    );
    const feedback = { initialNow: now, refreshKey: "1", stageSlug: "custom" };
    const view = render(
      <SessionExecutionProvider>
        <Publisher value={{ ...run, status: "success", isActive: false }} />
        <SessionStageStatus {...statusProps} feedback={feedback} phaseStatus="rejected" />
      </SessionExecutionProvider>,
    );
    expect(await screen.findByText("Add a test.")).toBeTruthy();
    const region = screen.getByRole("region", { name: "Stage status" });
    expect(within(region).getByRole("status").textContent).toBe("Custom stage · Changes requested");
    expect(region.textContent).toContain("Check the latest run and feedback for the next step.");
    expect(region.textContent).not.toContain("No action needed");
    // Feedback belongs to a rejected stage only.
    view.rerender(
      <SessionExecutionProvider>
        <Publisher />
        <SessionStageStatus {...statusProps} feedback={feedback} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    expect(screen.queryByText("Add a test.")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("does not claim nothing is needed for a stalled or failed run", () => {
    const view = render(
      <SessionExecutionProvider>
        <Publisher value={{ ...run, status: "error", isActive: false }} />
        <SessionStageStatus {...statusProps} phaseStatus="rejected" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("Custom stage · Run failed");
    expect(screen.queryByText(/No action needed/)).toBeNull();
    view.rerender(
      <SessionExecutionProvider>
        <Unavailable />
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("Custom stage · Run status unavailable");
    expect(screen.queryByText(/No action needed/)).toBeNull();
  });

  it("explains pull request publication while an in-progress stage waits on PR sync", () => {
    render(
      <SessionExecutionProvider>
        <Publisher value={{ ...run, status: "success", isActive: false }} />
        <SessionExecutionSummary {...props} phaseStatus="in_progress" />
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    const summary = screen.getByRole("region", { name: "Current execution" });
    expect(within(summary).getByRole("status").textContent).toBe(
      "Custom stage · Publishing pull request…",
    );
    expect(summary.textContent).toContain(
      "Code checkpoint saved. Wallie is pushing the branch and creating the pull request.",
    );
    const stageStatus = screen.getByRole("region", { name: "Stage status" });
    expect(within(stageStatus).getByRole("status").textContent).toBe(
      "Custom stage · Publishing pull request…",
    );
    expect(stageStatus.textContent).toContain(
      "Code checkpoint saved. Wallie is pushing the branch and creating the pull request.",
    );
  });
});
