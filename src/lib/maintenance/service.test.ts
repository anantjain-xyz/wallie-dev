import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  reapOrphanSandboxes: vi.fn(),
  reconcileLinearState: vi.fn(),
  sweepStalledRuns: vi.fn(),
  reconcileGitHubPrVerification: vi.fn(),
}));

vi.mock("@/worker/reconciler", () => ({
  reconcileLinearState: mocked.reconcileLinearState,
}));

vi.mock("@/worker/sandbox-reaper", () => ({
  reapOrphanSandboxes: mocked.reapOrphanSandboxes,
}));

vi.mock("@/worker/stall-detector", () => ({
  sweepStalledRuns: mocked.sweepStalledRuns,
}));
vi.mock("@/features/github/pr-verification-service", () => ({
  reconcileGitHubPrVerification: mocked.reconcileGitHubPrVerification,
}));

import { runMaintenanceTick } from "./service";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

function setupDefaults() {
  mocked.sweepStalledRuns.mockResolvedValue({
    retriedJobIds: ["job-retry"],
    stalledJobIds: [],
    stalledRunIds: ["run-stalled"],
    stoppedSandboxIds: ["sandbox-stalled"],
    claimedAttemptKeys: Array.from({ length: 40 }, (_, index) => `job-${index}:1`),
    events: [
      {
        event: "stall_retry",
        workspaceId: WORKSPACE_ID,
        jobId: "job-retry",
        attemptCount: 1,
        runId: "run-stalled",
        reason: "Stalled: no activity for 901s (timeout: 900s)",
      },
    ],
  });
  mocked.reconcileLinearState.mockResolvedValue({
    canceled: 1,
    checked: 3,
    rateLimited: false,
  });
  mocked.reconcileGitHubPrVerification.mockResolvedValue({ checked: 2, refreshed: 1, failed: 1 });
}

describe("runMaintenanceTick", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("runs workspace-scoped cleanup and reconciliation", async () => {
    setupDefaults();
    const admin = {};
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runMaintenanceTick({
      admin: admin as never,
      workspaceId: WORKSPACE_ID,
    });

    expect(mocked.sweepStalledRuns).toHaveBeenCalledWith(admin, 900_000, {
      workspaceId: WORKSPACE_ID,
    });
    // One stall among 40 claimed attempts is below the stall-rate threshold.
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      expect.objectContaining({
        event: "stall_retry",
        jobId: "job-retry",
        level: "warn",
        origin: "workspace-maintenance",
      }),
    ]);
    warn.mockRestore();
    expect(mocked.reconcileLinearState).toHaveBeenCalledWith(admin, {
      workspaceId: WORKSPACE_ID,
    });
    expect(mocked.reapOrphanSandboxes).not.toHaveBeenCalled();
    expect(mocked.reconcileGitHubPrVerification).toHaveBeenCalledExactlyOnceWith(admin, {
      workspaceId: WORKSPACE_ID,
    });
    expect(result).toEqual({
      cleanup: {
        retriedJobIds: ["job-retry"],
        stalledRunIds: ["run-stalled"],
        stoppedSandboxIds: ["sandbox-stalled"],
        terminalErroredJobIds: [],
      },
      reconciliation: {
        canceled: 1,
        checked: 3,
        rateLimited: false,
      },
      githubVerification: { checked: 2, refreshed: 1, failed: 1 },
    });
  });

  it("fails closed without a valid workspace before starting any check", async () => {
    await expect(runMaintenanceTick({ admin: {} as never, workspaceId: "" })).rejects.toThrow(
      "requires a valid workspace id",
    );
    for (const operation of Object.values(mocked)) expect(operation).not.toHaveBeenCalled();
  });

  it("retains completed checks when one check throws and forwards incomplete results", async () => {
    setupDefaults();
    mocked.reconcileGitHubPrVerification.mockRejectedValueOnce(new Error("Refresh unavailable"));
    mocked.reconcileLinearState.mockResolvedValueOnce({
      canceled: 0,
      checked: 1,
      rateLimited: true,
      incomplete: true,
    });

    const result = await runMaintenanceTick({ admin: {} as never, workspaceId: WORKSPACE_ID });
    expect(result.cleanup?.retriedJobIds).toEqual(["job-retry"]);
    expect(result.githubVerification).toBeNull();
    expect(result.reconciliation).toEqual({
      canceled: 0,
      checked: 1,
      rateLimited: true,
      incomplete: true,
    });
  });
});
