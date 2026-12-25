import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const work = vi.hoisted(() => {
  const ran: string[] = [];
  const failing = new Map<string, () => Promise<never>>();
  /** A maintenance job that records its start, then answers or fails as the test says. */
  const job = (name: string, value: unknown = undefined) => ({
    [name]: () => {
      ran.push(name);
      return failing.get(name)?.() ?? Promise.resolve(value);
    },
  });
  return { failing, job, ran };
});

vi.mock("@/lib/pipeline/checkpoint-publication", () =>
  work.job("drainCheckpointPublications", { adopted: 0, failed: 0, events: [] }),
);
vi.mock("@/lib/pipeline/canonical-pr-publisher", () => work.job("drainCanonicalPullRequests"));
vi.mock("@/lib/pipeline/auto-approve-plan", () => work.job("drainAutoApprovedPlanStages"));
vi.mock("@/lib/pipeline/pr-merge", () => work.job("drainSessionPrMerges"));
vi.mock("@/features/github/pr-verification-service", () =>
  work.job("reconcileGitHubPrVerification"),
);
vi.mock("@/lib/pipeline/pr-readiness", () => work.job("reconcilePrReadiness"));
vi.mock("@/lib/pipeline/review-repair", () => ({
  createReviewRepairDriver: () => ({}),
  ...work.job("settleReviewRepairs"),
}));
vi.mock("@/lib/pipeline/review-thread-write-back", () => work.job("drainReviewThreadWriteBacks"));
vi.mock("@/lib/pipeline/review-ready-hold", () => work.job("reconcileReviewReadyHolds"));
vi.mock("@/lib/pipeline/checkpoint-cleanup", () => work.job("drainCheckpointCleanup"));
vi.mock("@/lib/factory-workflows/sandbox-stop-drain", () =>
  work.job("drainFactoryWorkflowSandboxStops"),
);
vi.mock("@/lib/agent-config/provider-model-catalog-refresh", () =>
  work.job("refreshProviderModelCatalog"),
);
vi.mock("./reconciler", () =>
  work.job("reconcileLinearState", { canceled: 0, checked: 0, rateLimited: false }),
);
vi.mock("@/lib/storage/session-attachment-cleanup", () =>
  work.job("cleanupExpiredSessionAttachments", { deleted: 0, failed: 0 }),
);
vi.mock("@/lib/storage/bot-message-image-cleanup", () =>
  work.job("cleanupExpiredBotMessageImages", { deleted: 0, failed: 0 }),
);
vi.mock("@/lib/workspaces/deletion", () =>
  work.job("resumePendingWorkspaceDeletions", { deleted: 0 }),
);

import { runReconciliation } from "./reconciliation";

const JOBS = [
  "cleanupExpiredBotMessageImages",
  "cleanupExpiredSessionAttachments",
  "drainAutoApprovedPlanStages",
  "drainCanonicalPullRequests",
  "drainCheckpointCleanup",
  "drainCheckpointPublications",
  "drainFactoryWorkflowSandboxStops",
  "drainReviewThreadWriteBacks",
  "drainSessionPrMerges",
  "reconcileGitHubPrVerification",
  "reconcileLinearState",
  "reconcilePrReadiness",
  "reconcileReviewReadyHolds",
  "refreshProviderModelCatalog",
  "resumePendingWorkspaceDeletions",
  "settleReviewRepairs",
];

describe("reconciliation sweep invariants", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Fix: f88aa0be (#1147)
  it("every reconciliation job runs once per sweep whichever other jobs fail, and each failure is reported", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          { weight: 1, arbitrary: fc.subarray(JOBS) },
          { weight: 1, arbitrary: fc.subarray(JOBS, { minLength: 1, maxLength: 2 }) },
        ),
        fc.boolean(),
        async (failing, synchronously) => {
          work.ran.length = 0;
          work.failing.clear();
          const errors = failing.map((name) => new Error(`${name} unavailable`));
          failing.forEach((name, index) => {
            work.failing.set(name, () => {
              if (synchronously) throw errors[index];
              return Promise.reject(errors[index]);
            });
          });

          const reported = await runReconciliation({} as never).then(
            (failures) => failures.map((failure) => failure.error),
            (error: unknown) => ["the sweep itself rejected", error],
          );

          expect([...work.ran].sort()).toEqual(JOBS);
          expect(new Set(reported)).toEqual(new Set(errors));
          expect(reported).toHaveLength(errors.length);
        },
      ),
      { numRuns: 200 },
    );
  });
});
