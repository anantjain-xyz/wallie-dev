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
const snapshot = { sessionId: "session", run, stalled: false };
function Publisher({ value = run }: { value?: WallieRun }) {
  usePublishExecution({
    sessionId: "session",
    run: value,
    nowMs: Date.parse(now),
    stallTimeoutMs: 60000,
  });
  return null;
}
function Unavailable() {
  usePublishExecutionUnavailable();
  return null;
}
const statusProps = {
  sessionId: "session",
  stageId: "stage",
  stageName: "Custom stage",
};
afterEach(cleanup);
describe("execution summary", () => {
  it("keeps authoritative review state separate from run state", () => {
    expect(executionStateLabel("awaiting_review", snapshot, "stage")).toBe("Ready for your review");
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
        <Publisher value={{ ...run, status: "canceled", isActive: false }} />
        <SessionStageStatus {...statusProps} phaseStatus="rejected" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Run canceled")).toBeTruthy();
    expect(screen.queryByText(/may still be progressing|No action needed/)).toBeNull();
  });
  it("shows an active rerun while the session still has rejected status", () => {
    expect(executionStateLabel("rejected", snapshot, "stage")).toBe("Queued");
    expect(
      executionStateLabel("rejected", { ...snapshot, run: { ...run, status: "running" } }, "stage"),
    ).toBe("Run in progress");
    render(
      <SessionExecutionProvider>
        <Publisher />
        <SessionStageStatus {...statusProps} phaseStatus="rejected" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Queued")).toBeTruthy();
    expect(screen.queryByText(/trying again/)).toBeNull();
  });

  it("replaces loading with a truthful error and recovers when history mounts", () => {
    const view = render(
      <SessionExecutionProvider>
        <Unavailable />
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Run status unavailable")).toBeTruthy();
    view.rerender(
      <SessionExecutionProvider>
        <Publisher />
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
    );
    expect(screen.getByText("Custom stage · Queued")).toBeTruthy();
  });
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
        <SessionStageStatus {...statusProps} phaseStatus="in_progress" />
      </SessionExecutionProvider>,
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
