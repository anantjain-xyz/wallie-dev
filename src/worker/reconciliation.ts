import type { SupabaseClient } from "@supabase/supabase-js";

import { reconcileGitHubPrVerification } from "@/features/github/pr-verification-service";
import { drainFactoryWorkflowSandboxStops } from "@/lib/factory-workflows/sandbox-stop-drain";
import { drainAutoApprovedPlanStages } from "@/lib/pipeline/auto-approve-plan";
import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import { drainCheckpointCleanup } from "@/lib/pipeline/checkpoint-cleanup";
import { drainCheckpointPublications } from "@/lib/pipeline/checkpoint-publication";
import { drainSessionPrMerges } from "@/lib/pipeline/pr-merge";
import { refreshProviderModelCatalog } from "@/lib/agent-config/provider-model-catalog-refresh";
import { reconcilePrReadiness } from "@/lib/pipeline/pr-readiness";
import { reconcileReviewReadyHolds } from "@/lib/pipeline/review-ready-hold";
import { createReviewRepairDriver, settleReviewRepairs } from "@/lib/pipeline/review-repair";
import { drainReviewThreadWriteBacks } from "@/lib/pipeline/review-thread-write-back";
import { cleanupExpiredBotMessageImages } from "@/lib/storage/bot-message-image-cleanup";
import { cleanupExpiredSessionAttachments } from "@/lib/storage/session-attachment-cleanup";
import type { Database } from "@/lib/supabase/database.types";
import { emitRecoveryEvents } from "@/lib/worker/recovery-events";
import { resumePendingWorkspaceDeletions } from "@/lib/workspaces/deletion";

import { reconcileLinearState } from "./reconciler";

type AdminClient = SupabaseClient<Database>;

export interface WorkerStep {
  name: string;
  run: () => Promise<unknown>;
}

export interface WorkerStepFailure {
  step: string;
  error: unknown;
}

/**
 * Run steps in order, isolating each: a throwing step is logged with its name
 * and the remaining steps still run.
 */
export async function runIsolatedSteps(
  label: string,
  steps: readonly WorkerStep[],
): Promise<WorkerStepFailure[]> {
  const failures: WorkerStepFailure[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch (error) {
      failures.push({ error, step: step.name });
      console.error(`[worker] ${label} step failed`, { error, step: step.name });
    }
  }
  return failures;
}

/**
 * The Node worker's reconciliation sweep. Order matters for the review steps:
 * finished automatic repairs settle before review-ready holds are read, so a
 * failed repair run is back in human review first. A failed step never skips
 * the steps after it; it retries on the next sweep.
 */
export async function runReconciliation(admin: AdminClient): Promise<WorkerStepFailure[]> {
  const failures = await runIsolatedSteps("reconciliation", [
    {
      name: "checkpoint publication",
      run: async () => {
        const published = await drainCheckpointPublications(admin, { prDrain: "skip" });
        emitRecoveryEvents(published.events, { origin: "node-worker" });
      },
    },
    { name: "canonical PR", run: () => drainCanonicalPullRequests(admin) },
    { name: "plan auto-approval", run: () => drainAutoApprovedPlanStages(admin) },
    // Squash-merges PRs whose final stage was approved; leased and retried
    // with backoff, so a failure here waits for the next sweep.
    { name: "PR merge", run: () => drainSessionPrMerges(admin) },
    { name: "GitHub PR verification", run: () => reconcileGitHubPrVerification(admin) },
    // Best-effort readiness drain: a failed evaluation leaves the prior
    // decision, and the approval gate still fails closed without one.
    { name: "PR readiness", run: () => reconcilePrReadiness(admin) },
    // Review-ready holds settle from the same stored observations; the SQL
    // deadline sweep still releases every hold if these fail.
    { name: "automatic repair settle", run: () => settleReviewRepairs(admin) },
    // Replies on automated-review threads once a repair published and the PR
    // head is the repaired commit; best-effort and leased.
    { name: "review thread write-back", run: () => drainReviewThreadWriteBacks(admin) },
    {
      name: "review-ready holds",
      run: () => reconcileReviewReadyHolds(admin, { repair: createReviewRepairDriver(admin) }),
    },
    { name: "checkpoint cleanup", run: () => drainCheckpointCleanup(admin) },
    { name: "workflow sandbox stops", run: () => drainFactoryWorkflowSandboxStops(admin) },
    // Leased in the database: fetches OpenRouter's public model list at most
    // every 12 hours across every worker and Cloudflare maintenance runner.
    { name: "model catalog refresh", run: () => refreshProviderModelCatalog(admin) },
  ]);

  // These three are independent and run concurrently, each isolated.
  let linear: Awaited<ReturnType<typeof reconcileLinearState>> | undefined;
  let attachmentCleanup: Awaited<ReturnType<typeof cleanupExpiredSessionAttachments>> | undefined;
  let botImageCleanup: Awaited<ReturnType<typeof cleanupExpiredBotMessageImages>> | undefined;
  let workspaceDeletion: Awaited<ReturnType<typeof resumePendingWorkspaceDeletions>> | undefined;
  const concurrentFailures = await Promise.all([
    runIsolatedSteps("reconciliation", [
      {
        name: "Linear reconciliation",
        run: async () => {
          linear = await reconcileLinearState(admin);
        },
      },
    ]),
    runIsolatedSteps("reconciliation", [
      {
        name: "attachment cleanup",
        run: async () => {
          attachmentCleanup = await cleanupExpiredSessionAttachments(admin);
        },
      },
      {
        name: "bot image cleanup",
        run: async () => {
          botImageCleanup = await cleanupExpiredBotMessageImages(admin);
        },
      },
    ]),
    runIsolatedSteps("reconciliation", [
      {
        name: "workspace cleanup",
        run: async () => {
          workspaceDeletion = await resumePendingWorkspaceDeletions(admin);
        },
      },
    ]),
  ]);
  failures.push(...concurrentFailures.flat());

  if (
    (linear && (linear.canceled > 0 || linear.rateLimited)) ||
    (attachmentCleanup && (attachmentCleanup.deleted > 0 || attachmentCleanup.failed > 0)) ||
    (botImageCleanup && (botImageCleanup.deleted > 0 || botImageCleanup.failed > 0)) ||
    (workspaceDeletion && workspaceDeletion.deleted > 0)
  ) {
    console.log("[worker] reconciliation results", {
      attachmentCleanup,
      botImageCleanup,
      workspaceDeletion,
      canceled: linear?.canceled,
      checked: linear?.checked,
      rateLimited: linear?.rateLimited,
    });
  }

  return failures;
}
