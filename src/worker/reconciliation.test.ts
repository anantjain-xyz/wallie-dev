import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { calls, mocked } = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    mocked: {
      step: (name: string, value: unknown = undefined) =>
        vi.fn(async () => {
          calls.push(name);
          return value;
        }),
    },
  };
});

vi.mock("@/lib/pipeline/checkpoint-publication", () => ({
  drainCheckpointPublications: mocked.step("checkpoint publication", {
    adopted: 0,
    failed: 0,
    events: [],
  }),
}));
vi.mock("@/lib/pipeline/canonical-pr-publisher", () => ({
  drainCanonicalPullRequests: mocked.step("canonical PR"),
}));
vi.mock("@/lib/pipeline/auto-approve-plan", () => ({
  drainAutoApprovedPlanStages: mocked.step("plan auto-approval"),
}));
vi.mock("@/lib/pipeline/pr-merge", () => ({
  drainSessionPrMerges: mocked.step("PR merge"),
}));
vi.mock("@/features/github/pr-verification-service", () => ({
  reconcileGitHubPrVerification: mocked.step("GitHub PR verification"),
}));
vi.mock("@/lib/pipeline/pr-readiness", () => ({
  reconcilePrReadiness: mocked.step("PR readiness"),
}));
vi.mock("@/lib/pipeline/review-repair", () => ({
  createReviewRepairDriver: vi.fn(() => ({})),
  settleReviewRepairs: mocked.step("automatic repair settle"),
}));
vi.mock("@/lib/pipeline/review-thread-write-back", () => ({
  drainReviewThreadWriteBacks: mocked.step("review thread write-back"),
}));
vi.mock("@/lib/pipeline/review-ready-hold", () => ({
  reconcileReviewReadyHolds: mocked.step("review-ready holds"),
}));
vi.mock("@/lib/pipeline/checkpoint-cleanup", () => ({
  drainCheckpointCleanup: mocked.step("checkpoint cleanup"),
}));
vi.mock("@/lib/factory-workflows/sandbox-stop-drain", () => ({
  drainFactoryWorkflowSandboxStops: mocked.step("workflow sandbox stops"),
}));
vi.mock("@/lib/agent-config/provider-model-catalog-refresh", () => ({
  refreshProviderModelCatalog: mocked.step("model catalog refresh"),
}));
vi.mock("./reconciler", () => ({
  reconcileLinearState: mocked.step("Linear reconciliation", {
    canceled: 1,
    checked: 2,
    rateLimited: false,
  }),
}));
vi.mock("@/lib/storage/session-attachment-cleanup", () => ({
  cleanupExpiredSessionAttachments: mocked.step("attachment cleanup", { deleted: 0, failed: 0 }),
}));
vi.mock("@/lib/storage/bot-message-image-cleanup", () => ({
  cleanupExpiredBotMessageImages: mocked.step("bot image cleanup", { deleted: 0, failed: 0 }),
}));
vi.mock("@/lib/workspaces/deletion", () => ({
  resumePendingWorkspaceDeletions: mocked.step("workspace cleanup", { deleted: 0 }),
}));

import { reconcileGitHubPrVerification } from "@/features/github/pr-verification-service";
import { drainCheckpointPublications } from "@/lib/pipeline/checkpoint-publication";
import { cleanupExpiredSessionAttachments } from "@/lib/storage/session-attachment-cleanup";

import { runIsolatedSteps, runReconciliation } from "./reconciliation";

const ALL_STEPS = [
  "checkpoint publication",
  "canonical PR",
  "plan auto-approval",
  "PR merge",
  "GitHub PR verification",
  "PR readiness",
  "automatic repair settle",
  "review thread write-back",
  "review-ready holds",
  "checkpoint cleanup",
  "workflow sandbox stops",
  "model catalog refresh",
  "Linear reconciliation",
  "attachment cleanup",
  "workspace cleanup",
  // Runs after attachment cleanup in the same isolated group, so it starts after
  // the concurrent workspace cleanup.
  "bot image cleanup",
];

let consoleError: ReturnType<typeof vi.spyOn>;
let consoleLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  calls.length = 0;
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  consoleLog.mockRestore();
});

describe("runIsolatedSteps", () => {
  it("keeps running later steps after one throws and reports the failing step", async () => {
    const ran: string[] = [];
    const error = new Error("boom");

    const failures = await runIsolatedSteps("maintenance", [
      { name: "first", run: async () => void ran.push("first") },
      {
        name: "second",
        run: async () => {
          throw error;
        },
      },
      { name: "third", run: async () => void ran.push("third") },
    ]);

    expect(ran).toEqual(["first", "third"]);
    expect(failures).toEqual([{ error, step: "second" }]);
    expect(consoleError).toHaveBeenCalledWith("[worker] maintenance step failed", {
      error,
      step: "second",
    });
  });
});

describe("runReconciliation", () => {
  it("runs every step in order", async () => {
    expect(await runReconciliation({} as never)).toEqual([]);
    expect(calls).toEqual(ALL_STEPS);
    expect(consoleLog).toHaveBeenCalledWith("[worker] reconciliation results", {
      attachmentCleanup: { deleted: 0, failed: 0 },
      botImageCleanup: { deleted: 0, failed: 0 },
      canceled: 1,
      checked: 2,
      rateLimited: false,
      workspaceDeletion: { deleted: 0 },
    });
  });

  it("reports each publication that maintenance adopted as a recovery event", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vi.mocked(drainCheckpointPublications).mockResolvedValueOnce({
        adopted: 1,
        failed: 0,
        events: [
          {
            event: "publication_adoption_recovered",
            workspaceId: "ws-1",
            sessionId: "session-1",
            jobId: "job-1",
            attemptCount: 1,
            runId: "run-1",
            publicationAttemptCount: 2,
          },
        ],
      });

      expect(await runReconciliation({} as never)).toEqual([]);
      expect(drainCheckpointPublications).toHaveBeenCalledWith({}, { prDrain: "skip" });
      expect(consoleWarn).toHaveBeenCalledOnce();
      expect(JSON.parse(String(consoleWarn.mock.calls[0]?.[0]))).toMatchObject({
        kind: "wallie.recovery",
        level: "warn",
        origin: "node-worker",
        event: "publication_adoption_recovered",
        runId: "run-1",
      });
    } finally {
      consoleWarn.mockRestore();
    }
  });

  it("still runs the later steps when GitHub PR verification throws", async () => {
    const error = new Error("GitHub unavailable");
    vi.mocked(reconcileGitHubPrVerification).mockRejectedValueOnce(error);

    const failures = await runReconciliation({} as never);

    expect(calls).toEqual(ALL_STEPS.filter((step) => step !== "GitHub PR verification"));
    expect(failures).toEqual([{ error, step: "GitHub PR verification" }]);
    expect(consoleError).toHaveBeenCalledWith("[worker] reconciliation step failed", {
      error,
      step: "GitHub PR verification",
    });
  });

  it("keeps the other concurrent results when one of them throws", async () => {
    const error = new Error("storage unavailable");
    vi.mocked(cleanupExpiredSessionAttachments).mockRejectedValueOnce(error);

    const failures = await runReconciliation({} as never);

    expect(calls).toContain("Linear reconciliation");
    expect(calls).toContain("workspace cleanup");
    expect(failures).toEqual([{ error, step: "attachment cleanup" }]);
    expect(consoleLog).toHaveBeenCalledWith(
      "[worker] reconciliation results",
      expect.objectContaining({ attachmentCleanup: undefined, canceled: 1 }),
    );
  });
});
