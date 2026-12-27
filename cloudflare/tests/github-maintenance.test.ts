import { env } from "cloudflare:workers";
import { introspectWorkflowInstance, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { reconcileLinearLinkedOutcomes } from "@/lib/connectors/linear-outcomes";
import { reconcileGitHubPrVerification } from "@/features/github/pr-verification-service";
import { drainAcceptedTriageRoute } from "@/lib/factory-workflows/triage-dispatch";
import { drainAuthoredFactoryWorkflowBatch } from "@/lib/factory-workflows/authoring-dispatch";
import { reconcilePrReadiness } from "@/lib/pipeline/pr-readiness";
import { reconcileReviewReadyHolds } from "@/lib/pipeline/review-ready-hold";
import { createReviewRepairDriver, settleReviewRepairs } from "@/lib/pipeline/review-repair";
import { drainReviewThreadWriteBacks } from "@/lib/pipeline/review-thread-write-back";
import { sweepStalledRuns, type StallSweepResult } from "@/worker/stall-detector";
import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import { drainSessionPrMerges } from "@/lib/pipeline/pr-merge";
import { drainCheckpointPublications } from "@/lib/pipeline/checkpoint-publication";
import { drainFactoryWorkflowRepositoryDeliveries } from "@/lib/factory-workflows/repository-delivery";
import { drainFactoryWorkflowBranches } from "@/lib/factory-workflows/branch-dispatch";
import {
  drainExactFactoryWorkflowReview,
  drainExactFactoryWorkflowReviewRepair,
  expireExactFactoryWorkflowReview,
} from "@/lib/factory-workflows/exact-review-runtime";
import { cleanupExpiredBotMessageImages } from "@/lib/storage/bot-message-image-cleanup";
import { cleanupExpiredSessionAttachments } from "@/lib/storage/session-attachment-cleanup";
import { cleanupRunExports, drainRunExports } from "@/lib/run-exports/worker";
import { drainRunRetention } from "@/lib/run-retention/maintenance";
import { pruneFactoryOAuthCredentials } from "@/lib/factory-oauth/maintenance";
import { pruneFactoryCommandAdmissions } from "@/lib/factory-command-authorization/maintenance";
import { drainFactoryDiagnoses } from "@/lib/factory-diagnosis/worker";
import { drainFactoryJudges } from "@/lib/factory-evaluations/judge-worker";
import { pruneFactoryEventOutbox } from "@/lib/factory-event-subscriptions/maintenance";
import { requestFactoryEventDispatch } from "@/lib/factory-event-subscriptions/relay";
import { refreshProviderModelCatalog } from "@/lib/agent-config/provider-model-catalog-refresh";
import { drainFactoryWorkflowSandboxStops } from "@/lib/factory-workflows/sandbox-stop-drain";
import { reapOrphanSandboxes, type SandboxReapResult } from "@/worker/sandbox-reaper";
import { RUNTIME_INVARIANT_MONITOR_TICKS } from "@/worker/invariant-monitor";
import { Dispatcher, type Env } from "../index";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
// Session-event notices have their own test (bot-events.test.ts); here they only
// record that a dispatch asked for a drain.
const botSessionEventRuns = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/bots/events", () => ({
  drainBotSessionEvents: vi.fn(),
  createBotSessionEventDrainer: () => ({
    run: () => {
      botSessionEventRuns.count++;
      return false;
    },
    running: () => false,
    hasMore: () => false,
  }),
}));
vi.mock("@/lib/connectors/linear-outcomes", () => ({ reconcileLinearLinkedOutcomes: vi.fn() }));
vi.mock("@/features/github/pr-verification-service", () => ({
  reconcileGitHubPrVerification: vi.fn(),
}));
vi.mock("@/lib/pipeline/pr-readiness", () => ({ reconcilePrReadiness: vi.fn() }));
vi.mock("@/lib/pipeline/review-ready-hold", () => ({ reconcileReviewReadyHolds: vi.fn() }));
vi.mock("@/lib/pipeline/review-repair", () => ({
  createReviewRepairDriver: vi.fn(() => ({ driver: "review-repair" })),
  settleReviewRepairs: vi.fn(),
}));
vi.mock("@/lib/pipeline/review-thread-write-back", () => ({
  drainReviewThreadWriteBacks: vi.fn(),
}));
vi.mock("@/lib/factory-workflows/triage-dispatch", () => ({ drainAcceptedTriageRoute: vi.fn() }));
vi.mock("@/lib/factory-workflows/authoring-dispatch", () => ({
  drainAuthoredFactoryWorkflowBatch: vi.fn(),
}));
vi.mock("@/lib/pipeline/canonical-pr-publisher", () => ({ drainCanonicalPullRequests: vi.fn() }));
vi.mock("@/lib/pipeline/pr-merge", () => ({ drainSessionPrMerges: vi.fn() }));
vi.mock("@/lib/pipeline/checkpoint-publication", () => ({ drainCheckpointPublications: vi.fn() }));
vi.mock("@/lib/pipeline/checkpoint-cleanup", () => ({ drainCheckpointCleanup: vi.fn() }));
vi.mock("@/worker/stall-detector", () => ({ sweepStalledRuns: vi.fn() }));
vi.mock("@/worker/reconciler", () => ({ reconcileLinearState: vi.fn() }));
vi.mock("@/worker/sandbox-reaper", () => ({ reapOrphanSandboxes: vi.fn() }));
vi.mock("@/lib/factory-workflows/sandbox-stop-drain", () => ({
  drainFactoryWorkflowSandboxStops: vi.fn(),
}));
vi.mock("@/lib/agent-config/provider-model-catalog-refresh", () => ({
  refreshProviderModelCatalog: vi.fn(),
}));
vi.mock("@/lib/storage/session-attachment-cleanup", () => ({
  cleanupExpiredSessionAttachments: vi.fn(),
}));
vi.mock("@/lib/storage/bot-message-image-cleanup", () => ({
  cleanupExpiredBotMessageImages: vi.fn(),
}));
vi.mock("@/lib/run-retention/maintenance", () => ({ drainRunRetention: vi.fn() }));
vi.mock("@/lib/factory-oauth/maintenance", () => ({ pruneFactoryOAuthCredentials: vi.fn() }));
vi.mock("@/lib/factory-command-authorization/maintenance", () => ({
  pruneFactoryCommandAdmissions: vi.fn(),
}));
vi.mock("@/lib/factory-diagnosis/worker", () => ({ drainFactoryDiagnoses: vi.fn() }));
vi.mock("@/lib/factory-evaluations/judge-worker", () => ({ drainFactoryJudges: vi.fn() }));
vi.mock("@/lib/factory-event-subscriptions/maintenance", () => ({
  pruneFactoryEventOutbox: vi.fn(),
}));
vi.mock("@/lib/factory-event-subscriptions/relay", () => ({
  requestFactoryEventDispatch: vi.fn(),
}));
vi.mock("@/lib/factory-workflows/repository-delivery", () => ({
  drainFactoryWorkflowRepositoryDeliveries: vi.fn(),
}));
vi.mock("@/lib/factory-workflows/branch-dispatch", () => ({
  drainFactoryWorkflowBranches: vi.fn(),
}));
vi.mock("@/lib/factory-workflows/exact-review-runtime", () => ({
  drainExactFactoryWorkflowReview: vi.fn(),
  drainExactFactoryWorkflowReviewRepair: vi.fn(),
  expireExactFactoryWorkflowReview: vi.fn(),
}));
vi.mock("@/lib/workspaces/deletion", () => ({ resumePendingWorkspaceDeletions: vi.fn() }));
vi.mock("@/lib/run-exports/worker", () => ({
  cleanupRunExports: vi.fn(),
  drainRunExports: vi.fn(),
}));

function stallSweep(overrides: Partial<StallSweepResult> = {}): StallSweepResult {
  return {
    stalledRunIds: [],
    stalledJobIds: [],
    stoppedSandboxIds: [],
    retriedJobIds: [],
    counts: {
      claimedAttempts: 0,
      heartbeatProtected: 0,
      retried: 0,
      terminal: 0,
      publicationAcksRecovered: 0,
      sandboxesStopped: 0,
      incompleteSteps: 0,
    },
    claimedAttemptKeys: [],
    events: [],
    ...overrides,
  };
}
/** A maintenance tick on which the runtime invariant monitor also runs. */
const MONITORED_TICK = RUNTIME_INVARIANT_MONITOR_TICKS;
const RETRY_WARNING = "[cloudflare-maintenance] task will retry next cycle";

/** Names of the maintenance tasks that logged a retry warning. */
function retriedTasks(warn: { mock: { calls: unknown[][] } }) {
  return warn.mock.calls.flatMap(([message, detail]) =>
    message === RETRY_WARNING ? [(detail as { task: string }).task] : [],
  );
}

/**
 * What a healthy database returns to each maintenance RPC, so a test that
 * stubs only some tasks still runs every other task to completion.
 */
function healthyMaintenanceRpc(name: string) {
  const result = (data: unknown) => Promise.resolve({ data, error: null });
  switch (name) {
    case "process_factory_scorer_sampling":
      return {
        abortSignal: () => ({
          single: () =>
            result({ candidate_count: 0, eligible_count: 0, sampled_count: 0, excluded_count: 0 }),
        }),
      };
    case "maintain_factory_evaluation_queue":
      return {
        abortSignal: () => ({
          single: () =>
            result({
              receipts_processed: 0,
              jobs_admitted: 0,
              attempts_recovered: 0,
              jobs_requeued: 0,
              jobs_failed: 0,
            }),
        }),
      };
    case "process_factory_flow_projection":
      return { abortSignal: () => result({ processed: 0, hasMore: false }) };
    case "process_factory_routing_canary_alerts":
      return { abortSignal: () => result({ evaluated: 0, created: 0 }) };
    case "reconcile_factory_benchmark_schedules":
    case "reconcile_factory_benchmark_evaluations":
    case "process_factory_failure_cohorts":
    case "prune_factory_analytics_exports":
    case "expire_factory_delivery_dispatches":
    case "drain_github_connector_comment_retries":
      return { abortSignal: () => result(0) };
    case "list_due_factory_automation_schedules":
    case "list_factory_actions_dispatches":
    case "reserve_factory_actions_observations":
    case "claim_slack_connector_event":
    case "claim_slack_review_action":
    case "claim_connector_outbound_delivery":
    case "record_runtime_invariant_violations":
      return { abortSignal: () => result([]) };
    default:
      return { abortSignal: () => result(null) };
  }
}

function sandboxReap(overrides: Partial<SandboxReapResult> = {}): SandboxReapResult {
  return {
    reapedSandboxIds: [],
    activeProviderCount: 0,
    stopFailed: 0,
    listFailed: 0,
    connections: [],
    events: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(sweepStalledRuns).mockResolvedValue(stallSweep());
  vi.mocked(refreshProviderModelCatalog).mockResolvedValue({ status: "skipped" });
  vi.mocked(reapOrphanSandboxes).mockResolvedValue(sandboxReap());
  vi.mocked(drainCheckpointPublications).mockResolvedValue({ adopted: 0, failed: 0, events: [] });
  vi.mocked(drainSessionPrMerges).mockResolvedValue({
    claimed: 0,
    merged: 0,
    blocked: 0,
    failed: 0,
    superseded: 0,
    retried: 0,
  });
});

it.each([
  { scenario: "all tasks succeed", automationScheduleDue: true },
  { scenario: "the Slack inbox needs another batch", slackCleanupClaims: 4 },
  { scenario: "the Slack inbox reaches the maintenance batch limit", slackCleanupClaims: 32 },
  { scenario: "Slack reviews need another batch", slackReviewCleanupClaims: 4 },
  { scenario: "Slack reviews reach the maintenance batch limit", slackReviewCleanupClaims: 40 },
  { scenario: "the dispatcher cannot load pending jobs", dispatchFailure: true },
  { scenario: "accepted triage routing fails", triageFailure: true },
  { scenario: "exact workflow review fails", exactReviewFailure: true },
  { scenario: "GitHub verification fails", githubFailure: true },
  { scenario: "readiness fails", readinessFailure: true },
  {
    scenario: "several existing tasks fail",
    githubFailure: true,
    readinessFailure: true,
    oauthCleanupFailure: true,
    commandCleanupFailure: true,
    projectionFailure: true,
  },
  { scenario: "scorer sampling fails", samplingFailure: true },
  { scenario: "evaluation maintenance fails", evaluationFailure: true },
  { scenario: "failure cohort processing fails", failureCohortProcessingFailure: true },
  { scenario: "routing canary alert evaluation fails", canaryAlertFailure: true },
  { scenario: "benchmark scheduling fails", benchmarkFailure: true },
  { scenario: "a judge dispatch fails", judgeFailure: true },
  { scenario: "a diagnosis dispatch fails", diagnosisFailure: true },
  { scenario: "a workflow sandbox stop fails", sandboxStopFailure: true },
  { scenario: "automation occurrence admission fails", automationFailure: true },
  { scenario: "automation schedule reconciliation fails", automationScheduleFailure: true },
  { scenario: "delivery dispatch expiry fails", expiryFailure: true },
  { scenario: "monitoring incident admission fails", monitoringFailure: true },
  { scenario: "Linear issue discovery fails", linearDiscoveryFailure: true },
  { scenario: "Linear linked outcome delivery fails", linearOutcomesFailure: true },
])(
  "runs independent maintenance when $scenario",
  async ({
    dispatchFailure,
    triageFailure,
    exactReviewFailure,
    githubFailure,
    readinessFailure,
    oauthCleanupFailure,
    commandCleanupFailure,
    projectionFailure,
    samplingFailure,
    evaluationFailure,
    failureCohortProcessingFailure,
    canaryAlertFailure,
    benchmarkFailure,
    judgeFailure,
    diagnosisFailure,
    sandboxStopFailure,
    automationFailure,
    automationScheduleFailure,
    automationScheduleDue,
    expiryFailure,
    monitoringFailure,
    linearDiscoveryFailure,
    linearOutcomesFailure,
    slackCleanupClaims = 0,
    slackReviewCleanupClaims = 0,
  }) => {
    const bindings = env as unknown as Env;
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      lte: () => query,
      is: () => query,
      not: () => query,
      range: () => query,
      in: vi.fn(() => query),
      then(resolve: (value: { data: never[]; count: number; error: null }) => unknown) {
        return Promise.resolve({ data: [], count: 0, error: null }).then(resolve);
      },
    };
    const sample = vi.fn().mockResolvedValue(
      samplingFailure
        ? { data: null, error: { message: "Sampling temporarily unavailable" } }
        : {
            data: { candidate_count: 3, eligible_count: 2, sampled_count: 1, excluded_count: 1 },
            error: null,
          },
    );
    const evaluations = vi.fn().mockResolvedValue(
      evaluationFailure
        ? { data: null, error: { message: "Evaluation queue temporarily unavailable" } }
        : {
            data: {
              receipts_processed: 4,
              jobs_admitted: 2,
              attempts_recovered: 3,
              jobs_requeued: 2,
              jobs_failed: 1,
            },
            error: null,
          },
    );
    const dueSchedule = {
      workspaceId: "66110000-0000-4000-8000-000000000001",
      factoryId: "66110000-0000-4000-8000-000000000002",
      automationId: "66110000-0000-4000-8000-000000000003",
      revisionId: "66110000-0000-4000-8000-000000000004",
      cursorVersion: 1,
      admissionGeneration: 2,
      scannedThrough: "2026-10-31T06:00:00Z",
      through: "2026-11-01T06:35:00.000123+00:00",
      cron: "30 1 * * *",
      timeZone: "America/New_York",
    };
    const expiry = vi
      .fn()
      .mockResolvedValue(
        expiryFailure
          ? { data: null, error: { message: "Delivery dispatch expiry unavailable" } }
          : { data: 2, error: null },
      );
    let slackClaims = 0;
    let slackReviewClaims = 0;
    const rpc = vi.fn((name: string) => {
      if (name === "expire_factory_delivery_dispatches") return { abortSignal: expiry };
      if (
        name === "list_factory_actions_dispatches" ||
        name === "reserve_factory_actions_observations"
      ) {
        return { abortSignal: () => Promise.resolve({ data: [], error: null }) };
      }
      if (name === "reconcile_factory_benchmark_schedules") {
        return {
          abortSignal: () =>
            Promise.resolve(
              benchmarkFailure
                ? { data: null, error: { message: "Benchmark scheduling temporarily unavailable" } }
                : { data: 3, error: null },
            ),
        };
      }
      if (name === "reconcile_factory_benchmark_evaluations") {
        return { abortSignal: () => Promise.resolve({ data: 2, error: null }) };
      }
      if (name === "process_factory_scorer_sampling") {
        return { abortSignal: () => ({ single: sample }) };
      }
      if (name === "maintain_factory_evaluation_queue") {
        return { abortSignal: () => ({ single: evaluations }) };
      }
      if (name === "process_factory_failure_cohorts") {
        return {
          abortSignal: () =>
            Promise.resolve(
              failureCohortProcessingFailure
                ? { data: null, error: { message: "Failure cohort processing unavailable" } }
                : { data: 2, error: null },
            ),
        };
      }
      if (name === "process_factory_routing_canary_alerts") {
        return {
          abortSignal: () =>
            Promise.resolve(
              canaryAlertFailure
                ? { data: null, error: { message: "Routing alert evaluation unavailable" } }
                : { data: { evaluated: 2, created: 1 }, error: null },
            ),
        };
      }
      if (name === "admit_next_factory_monitoring_incident") {
        return {
          abortSignal: () =>
            Promise.resolve({
              data: null,
              error: monitoringFailure ? { message: "Monitoring temporarily unavailable" } : null,
            }),
        };
      }
      if (name === "claim_linear_issue_discovery") {
        return {
          abortSignal: () =>
            Promise.resolve({
              data: null,
              error: linearDiscoveryFailure ? { message: "Linear discovery unavailable" } : null,
            }),
        };
      }
      if (name === "list_due_factory_automation_schedules") {
        return {
          abortSignal: () =>
            Promise.resolve(
              automationScheduleFailure
                ? { data: null, error: { message: "Automation schedule selection unavailable" } }
                : { data: automationScheduleDue ? [dueSchedule] : [], error: null },
            ),
        };
      }
      if (name === "commit_factory_automation_schedule") {
        return { abortSignal: () => Promise.resolve({ data: true, error: null }) };
      }
      if (name === "admit_next_factory_automation_occurrence") {
        return {
          abortSignal: () =>
            Promise.resolve(
              automationFailure
                ? { data: null, error: { message: "Automation admission unavailable" } }
                : { data: null, error: null },
            ),
        };
      }
      if (name === "drain_github_connector_comment_retries") {
        return { abortSignal: () => Promise.resolve({ data: 0, error: null }) };
      }
      if (name === "claim_slack_connector_event") {
        const data = slackClaims++ < slackCleanupClaims ? [{ kind: "cleanup" }] : [];
        return { abortSignal: () => Promise.resolve({ data, error: null }) };
      }
      if (name === "claim_slack_review_action") {
        const data = slackReviewClaims++ < slackReviewCleanupClaims ? [{ kind: "cleanup" }] : [];
        return { abortSignal: () => Promise.resolve({ data, error: null }) };
      }
      if (name === "claim_connector_outbound_delivery") {
        return { abortSignal: () => Promise.resolve({ data: [], error: null }) };
      }
      if (name === "record_runtime_invariant_violations") {
        return { abortSignal: () => Promise.resolve({ data: [], error: null }) };
      }
      return {
        abortSignal: () =>
          Promise.resolve(
            name === "prune_factory_analytics_exports"
              ? { data: 1, error: null }
              : projectionFailure
                ? { data: null, error: { message: "Projection temporarily unavailable" } }
                : { data: { processed: 25, hasMore: false }, error: null },
          ),
      };
    });
    const loadPending = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "Pending dispatches unavailable" },
    });
    const dispatchQuery = {
      select: () => dispatchQuery,
      is: () => dispatchQuery,
      order: () => dispatchQuery,
      limit: loadPending,
    };
    const admin = {
      from: (table: string) => (table === "worker_dispatches" ? dispatchQuery : query),
      rpc,
    };
    vi.mocked(createSupabaseAdminClient).mockReturnValue(admin as never);
    if (linearOutcomesFailure) {
      vi.mocked(reconcileLinearLinkedOutcomes).mockRejectedValue(
        new Error("Linear outcome delivery unavailable."),
      );
    }
    if (triageFailure)
      vi.mocked(drainAcceptedTriageRoute).mockRejectedValue(
        new Error("Triage routing unavailable."),
      );
    if (exactReviewFailure)
      vi.mocked(drainExactFactoryWorkflowReview).mockRejectedValue(
        new Error("Review permit is unavailable."),
      );
    if (judgeFailure)
      vi.mocked(drainFactoryJudges).mockRejectedValue(new Error("Judge dispatch unavailable."));
    if (diagnosisFailure)
      vi.mocked(drainFactoryDiagnoses).mockRejectedValue(
        new Error("Diagnosis dispatch unavailable."),
      );
    if (githubFailure)
      vi.mocked(reconcileGitHubPrVerification).mockRejectedValue(
        new Error("temporarily unavailable"),
      );
    else
      vi.mocked(reconcileGitHubPrVerification).mockResolvedValue({
        checked: 1,
        refreshed: 1,
        failed: 0,
      });
    if (readinessFailure)
      vi.mocked(reconcilePrReadiness).mockRejectedValue(new Error("temporarily unavailable"));
    else
      vi.mocked(reconcilePrReadiness).mockResolvedValue({
        evaluated: 1,
        recorded: 1,
        failed: 0,
      });
    if (oauthCleanupFailure)
      vi.mocked(pruneFactoryOAuthCredentials).mockRejectedValue(
        new Error("temporarily unavailable"),
      );
    if (commandCleanupFailure) {
      vi.mocked(pruneFactoryCommandAdmissions).mockRejectedValue(
        new Error("temporarily unavailable"),
      );
      vi.mocked(requestFactoryEventDispatch).mockRejectedValue(
        new Error("relay temporarily unavailable"),
      );
    }
    if (sandboxStopFailure)
      vi.mocked(drainFactoryWorkflowSandboxStops).mockRejectedValue(
        new Error("Provider stop temporarily unavailable"),
      );
    let id = `maintenance-${crypto.randomUUID()}`;
    if (dispatchFailure) {
      const stub = bindings.DISPATCHER.getByName(id);
      const scheduled = await runInDurableObject(stub, async (_instance, state) => {
        const dispatcher = new Dispatcher(state, {
          ...bindings,
          WALLIE_WORKER_DISPATCH_ENABLED: "true",
        });
        await dispatcher.alarm();
        await state.storage.deleteAlarm();
        return state.storage.get<string>("maintenance");
      });
      if (!scheduled)
        throw new Error("Dispatch failure prevented maintenance from being scheduled.");
      id = scheduled;
    }
    const inspection = await introspectWorkflowInstance(bindings.MAINTENANCE, id);
    const warn = vi.spyOn(console, "warn");
    try {
      if (dispatchFailure) {
        expect(loadPending).toHaveBeenCalledExactlyOnceWith(100);
        expect(query.in).toHaveBeenCalledWith("status", ["queued", "started", "running"]);
        expect(query.in).toHaveBeenCalledWith("status", ["starting", "processing", "prompted"]);
      } else {
        await bindings.MAINTENANCE.create({ id, params: { tick: MONITORED_TICK } });
      }
      await inspection.waitForStatus("complete");
      // Only the tasks this scenario breaks may fail; a gap in the admin stub
      // must not quietly fail another task (and skip what it does).
      const expectedRetries = [
        [triageFailure, "accepted triage route"],
        [exactReviewFailure, "exact workflow review"],
        [githubFailure, "GitHub PR verification"],
        [readinessFailure, "PR readiness"],
        [benchmarkFailure, "benchmark schedules"],
        [sandboxStopFailure, "workflow sandbox stops"],
        [oauthCleanupFailure, "OAuth credential cleanup"],
        [commandCleanupFailure, "factory command cleanup"],
        [commandCleanupFailure, "factory event delivery"],
        [projectionFailure, "factory flow projection"],
        [samplingFailure, "factory scorer sampling"],
        [evaluationFailure, "factory evaluation queue"],
        [failureCohortProcessingFailure, "factory failure cohorts"],
        [canaryAlertFailure, "routing canary alerts"],
        [automationScheduleFailure, "factory automation schedules"],
        [automationFailure, "factory automation occurrences"],
        [expiryFailure, "factory delivery dispatch expiry"],
        [monitoringFailure, "factory monitoring incidents"],
        [linearDiscoveryFailure, "Linear issue discovery"],
        [linearOutcomesFailure, "Linear linked outcomes"],
        [judgeFailure, "factory judges"],
        [diagnosisFailure, "factory diagnosis"],
      ].flatMap(([failed, task]) => (failed ? [task] : []));
      // A dispatcher-scheduled pass can start before the spy is installed.
      if (!dispatchFailure) expect(retriedTasks(warn)).toEqual(expectedRetries);
      expect(slackClaims).toBe(Math.min(slackCleanupClaims + 1, 32));
      expect(rpc).toHaveBeenCalledWith("claim_slack_review_action", {});
      expect(slackReviewClaims).toBe(Math.min(slackReviewCleanupClaims + 1, 32));
      expect(warn).not.toHaveBeenCalledWith(
        "[cloudflare-maintenance] task will retry next cycle",
        expect.objectContaining({ task: "Slack review actions" }),
      );
      expect(warn).not.toHaveBeenCalledWith(
        "[cloudflare-maintenance] task will retry next cycle",
        expect.objectContaining({ task: "runtime invariant monitor" }),
      );
      expect(drainAcceptedTriageRoute).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainAuthoredFactoryWorkflowBatch).toHaveBeenCalledExactlyOnceWith(admin);
      expect(reconcileGitHubPrVerification).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainCanonicalPullRequests).toHaveBeenCalledExactlyOnceWith(admin);
      expect(vi.mocked(drainAcceptedTriageRoute).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(drainCanonicalPullRequests).mock.invocationCallOrder[0],
      );
      expect(vi.mocked(drainCanonicalPullRequests).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(reconcileGitHubPrVerification).mock.invocationCallOrder[0],
      );
      expect(drainSessionPrMerges).toHaveBeenCalledExactlyOnceWith(admin);
      expect(vi.mocked(drainCanonicalPullRequests).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(drainSessionPrMerges).mock.invocationCallOrder[0],
      );
      expect(reconcilePrReadiness).toHaveBeenCalledExactlyOnceWith(admin);
      expect(vi.mocked(reconcileGitHubPrVerification).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(reconcilePrReadiness).mock.invocationCallOrder[0],
      );
      expect(createReviewRepairDriver).toHaveBeenCalledWith(admin);
      expect(reconcileReviewReadyHolds).toHaveBeenCalledExactlyOnceWith(admin, {
        repair: { driver: "review-repair" },
      });
      expect(settleReviewRepairs).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainReviewThreadWriteBacks).toHaveBeenCalledExactlyOnceWith(admin);
      expect(vi.mocked(settleReviewRepairs).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(drainReviewThreadWriteBacks).mock.invocationCallOrder[0],
      );
      expect(vi.mocked(settleReviewRepairs).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(reconcileReviewReadyHolds).mock.invocationCallOrder[0],
      );
      expect(vi.mocked(reconcilePrReadiness).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(reconcileReviewReadyHolds).mock.invocationCallOrder[0],
      );
      expect(sweepStalledRuns).toHaveBeenCalledExactlyOnceWith(admin, 900_000);
      expect(drainFactoryWorkflowSandboxStops).toHaveBeenCalledExactlyOnceWith(admin);
      expect(refreshProviderModelCatalog).toHaveBeenCalledExactlyOnceWith(admin);
      expect(vi.mocked(reconcilePrReadiness).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(sweepStalledRuns).mock.invocationCallOrder[0],
      );
      expect(drainFactoryWorkflowBranches).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainFactoryWorkflowRepositoryDeliveries).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainExactFactoryWorkflowReview).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainExactFactoryWorkflowReviewRepair).toHaveBeenCalledExactlyOnceWith(admin);
      expect(expireExactFactoryWorkflowReview).toHaveBeenCalledExactlyOnceWith(admin);
      expect(cleanupExpiredSessionAttachments).toHaveBeenCalledExactlyOnceWith(admin);
      expect(cleanupExpiredBotMessageImages).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainRunRetention).toHaveBeenCalledExactlyOnceWith(admin);
      expect(pruneFactoryOAuthCredentials).toHaveBeenCalledExactlyOnceWith(admin);
      expect(pruneFactoryCommandAdmissions).toHaveBeenCalledExactlyOnceWith(admin);
      expect(requestFactoryEventDispatch).toHaveBeenCalledOnce();
      expect(pruneFactoryEventOutbox).toHaveBeenCalledExactlyOnceWith(admin);
      expect(rpc).toHaveBeenNthCalledWith(1, "reconcile_factory_benchmark_schedules", {
        p_limit: 25,
      });
      expect(vi.mocked(sweepStalledRuns).mock.invocationCallOrder[0]).toBeLessThan(
        rpc.mock.invocationCallOrder[0],
      );
      expect(rpc).toHaveBeenNthCalledWith(2, "reconcile_factory_benchmark_evaluations", {
        p_limit: 25,
      });
      expect(rpc).toHaveBeenNthCalledWith(3, "process_factory_flow_projection", {
        p_limit: 25,
      });
      expect(rpc).toHaveBeenNthCalledWith(4, "process_factory_scorer_sampling", { p_limit: 25 });
      expect(sample).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenNthCalledWith(5, "maintain_factory_evaluation_queue", { p_limit: 25 });
      expect(evaluations).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenNthCalledWith(6, "process_factory_failure_cohorts", {
        p_batch_size: 100,
      });
      expect(rpc).toHaveBeenNthCalledWith(7, "process_factory_routing_canary_alerts", {
        p_limit: 8,
      });
      expect(rpc).toHaveBeenNthCalledWith(8, "prune_factory_analytics_exports", { p_limit: 100 });
      expect(rpc).toHaveBeenNthCalledWith(9, "list_due_factory_automation_schedules");
      if (automationScheduleDue) {
        expect(rpc).toHaveBeenNthCalledWith(10, "commit_factory_automation_schedule", {
          p_workspace_id: dueSchedule.workspaceId,
          p_factory_id: dueSchedule.factoryId,
          p_automation_id: dueSchedule.automationId,
          p_revision_id: dueSchedule.revisionId,
          p_expected_cursor_version: 1,
          p_expected_admission_generation: 2,
          p_plan: {
            through: dueSchedule.through,
            occurrenceAt: "2026-11-01T05:30:00.000Z",
            nextDueAt: "2026-11-02T06:30:00.000Z",
          },
        });
      }
      expect(rpc).toHaveBeenNthCalledWith(
        automationScheduleDue ? 11 : 10,
        "admit_next_factory_automation_occurrence",
      );
      expect(rpc).toHaveBeenNthCalledWith(
        automationScheduleDue ? 12 : 11,
        "expire_factory_delivery_dispatches",
      );
      expect(expiry).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
      expect(rpc).toHaveBeenCalledWith("list_factory_actions_dispatches");
      expect(rpc).toHaveBeenCalledWith("reserve_factory_actions_observations");
      expect(rpc).toHaveBeenCalledWith("admit_next_factory_monitoring_incident");
      expect(rpc).toHaveBeenCalledWith("drain_github_connector_comment_retries");
      expect(rpc).toHaveBeenCalledWith("claim_connector_outbound_delivery", {
        p_provider: "github",
      });
      expect(rpc).toHaveBeenCalledWith("claim_linear_issue_discovery", {});
      expect(reconcileLinearLinkedOutcomes).toHaveBeenCalledExactlyOnceWith(admin, {
        budgetMs: 10_000,
      });
      if (linearOutcomesFailure) {
        expect(warn).toHaveBeenCalledWith("[cloudflare-maintenance] task will retry next cycle", {
          task: "Linear linked outcomes",
          error: "Error: Linear outcome delivery unavailable.",
        });
      }
      if (linearDiscoveryFailure) {
        expect(warn).toHaveBeenCalledWith("[cloudflare-maintenance] task will retry next cycle", {
          task: "Linear issue discovery",
          error:
            "Error: Could not claim Linear issue discovery. <- caused by: Linear discovery unavailable",
        });
      }
      if (monitoringFailure) {
        expect(warn).toHaveBeenCalledWith("[cloudflare-maintenance] task will retry next cycle", {
          task: "factory monitoring incidents",
          error:
            "Error: Could not admit monitoring incidents. <- caused by: Monitoring temporarily unavailable",
        });
      }
      if (judgeFailure) {
        expect(warn).toHaveBeenCalledWith("[cloudflare-maintenance] task will retry next cycle", {
          task: "factory judges",
          error: "Error: Judge dispatch unavailable.",
        });
      }
      if (diagnosisFailure) {
        expect(warn).toHaveBeenCalledWith("[cloudflare-maintenance] task will retry next cycle", {
          task: "factory diagnosis",
          error: "Error: Diagnosis dispatch unavailable.",
        });
      }
      if (expiryFailure) {
        expect(warn).toHaveBeenCalledWith("[cloudflare-maintenance] task will retry next cycle", {
          task: "factory delivery dispatch expiry",
          error:
            "Error: Could not expire delivery dispatches. <- caused by: Delivery dispatch expiry unavailable",
        });
      }
      expect(vi.mocked(sweepStalledRuns).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(cleanupExpiredSessionAttachments).mock.invocationCallOrder[0],
      );
      expect(drainRunExports).toHaveBeenCalledExactlyOnceWith(admin, { sliceMs: 20_000 });
      expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(drainRunExports).mock.invocationCallOrder[0],
      );
      expect(cleanupRunExports).toHaveBeenCalledExactlyOnceWith(admin);
      expect(drainFactoryJudges).toHaveBeenCalledExactlyOnceWith(admin, "workerd");
      expect(drainFactoryDiagnoses).toHaveBeenCalledExactlyOnceWith(admin, "workerd");
      expect(vi.mocked(cleanupRunExports).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(drainFactoryJudges).mock.invocationCallOrder[0],
      );
    } finally {
      warn.mockRestore();
      await inspection.dispose();
    }
  },
);

it("logs a failed wake-up check instead of treating it as idle work", async () => {
  const bindings = env as unknown as Env;
  const makeTable = (result: { data: unknown[] | null; error: { message: string } | null }) => {
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      order: () => query,
      limit: () => query,
      lte: () => query,
      in: () => query,
      then(resolve: (value: typeof result & { count: number }) => unknown) {
        return Promise.resolve({ ...result, count: result.data?.length ?? 0 }).then(resolve);
      },
    };
    return query;
  };
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const admin = {
    from: vi.fn((table: string) =>
      makeTable(
        table === "session_pr_sync"
          ? { data: null, error: { message: "statement timeout" } }
          : { data: [], error: null },
      ),
    ),
    rpc,
  };
  vi.mocked(createSupabaseAdminClient).mockReturnValue(admin as never);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  try {
    const stub = bindings.DISPATCHER.getByName(`wake-check-${crypto.randomUUID()}`);
    const before = Date.now();
    const nextAlarm = await runInDurableObject(stub, async (_instance, state) => {
      const maintenance = {
        get: vi.fn(async () => ({ status: async () => ({ status: "running" }) })),
        create: vi.fn(async () => ({ id: "maintenance-stub" })),
      };
      const dispatcher = new Dispatcher(state, {
        ...bindings,
        MAINTENANCE: maintenance as unknown as Env["MAINTENANCE"],
        WALLIE_WORKER_DISPATCH_ENABLED: "true",
        WALLIE_WORKER_AUTH_ENABLED: "false",
      });
      await dispatcher.alarm();
      const alarm = await state.storage.getAlarm();
      await state.storage.deleteAlarm();
      return alarm;
    });

    expect(warn).toHaveBeenCalledWith(
      "[cloudflare-dispatch] wake-up check failed; recovery alarm armed",
      { read: "due canonical PRs", error: "statement timeout" },
    );
    expect(drainCanonicalPullRequests).not.toHaveBeenCalled();
    // The recovery alarm still retries the check; only the 2-second re-arm is skipped.
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThanOrEqual(before + 30_000);
  } finally {
    warn.mockRestore();
  }
});

it("skips canonical PR queries, draining, and 2-second re-arms in auth-only mode", async () => {
  const bindings = env as unknown as Env;
  const queriedTables: string[] = [];
  const makeTable = (rows: unknown[]) => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      lte: () => query,
      in: () => query,
      then(resolve: (value: { data: unknown[]; count: number; error: null }) => unknown) {
        return Promise.resolve({ data: rows, count: rows.length, error: null }).then(resolve);
      },
    };
    return query;
  };
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const admin = {
    from: vi.fn((table: string) => {
      queriedTables.push(table);
      return makeTable(table === "session_pr_sync" ? [{ session_id: "sess-1" }] : []);
    }),
    rpc,
  };
  vi.mocked(createSupabaseAdminClient).mockReturnValue(admin as never);
  vi.mocked(drainCanonicalPullRequests).mockResolvedValue({ processed: 0, failed: 0 });

  const stub = bindings.DISPATCHER.getByName(`auth-only-${crypto.randomUUID()}`);
  const before = Date.now();
  const nextAlarm = await runInDurableObject(stub, async (_instance, state) => {
    const dispatcher = new Dispatcher(state, {
      ...bindings,
      WALLIE_WORKER_DISPATCH_ENABLED: "false",
      WALLIE_WORKER_AUTH_ENABLED: "true",
    });
    await dispatcher.alarm();
    const alarm = await state.storage.getAlarm();
    await state.storage.deleteAlarm();
    return alarm;
  });

  expect(queriedTables).not.toContain("session_pr_sync");
  expect(drainCanonicalPullRequests).not.toHaveBeenCalled();
  expect(nextAlarm).not.toBeNull();
  expect(nextAlarm!).toBeGreaterThanOrEqual(before + 30_000);
});

it("runs due canonical PR drains without blocking activeDispatch and deduplicates concurrent ticks", async () => {
  const bindings = env as unknown as Env;
  const makeTable = (rows: unknown[]) => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      lte: () => query,
      in: () => query,
      then(resolve: (value: { data: unknown[]; count: number; error: null }) => unknown) {
        return Promise.resolve({ data: rows, count: rows.length, error: null }).then(resolve);
      },
    };
    return query;
  };
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const admin = {
    from: vi.fn((table: string) =>
      makeTable(table === "session_pr_sync" ? [{ session_id: "sess-1" }] : []),
    ),
    rpc,
  };
  vi.mocked(createSupabaseAdminClient).mockReturnValue(admin as never);

  let releasePrDrain!: (value: { processed: number; failed: number }) => void;
  const pendingPrDrain = new Promise<{ processed: number; failed: number }>((resolve) => {
    releasePrDrain = resolve;
  });
  vi.mocked(drainCanonicalPullRequests).mockReturnValue(pendingPrDrain);

  const stub = bindings.DISPATCHER.getByName(`pr-drain-${crypto.randomUUID()}`);
  const result = await runInDurableObject(stub, async (_instance, state) => {
    const waitUntil = vi.spyOn(state, "waitUntil");
    const maintenance = {
      get: vi.fn(async () => ({ status: async () => ({ status: "running" }) })),
      create: vi.fn(async () => ({ id: "maintenance-stub" })),
    };
    const dispatcher = new Dispatcher(state, {
      ...bindings,
      MAINTENANCE: maintenance as unknown as Env["MAINTENANCE"],
      WALLIE_WORKER_DISPATCH_ENABLED: "true",
      WALLIE_WORKER_AUTH_ENABLED: "false",
    });
    const before = Date.now();
    botSessionEventRuns.count = 0;
    await dispatcher.alarm();
    const firstAlarm = await state.storage.getAlarm();
    // Second alarm must complete while the first PR drain is still pending and
    // must not spawn a duplicate canonical PR drain.
    await dispatcher.alarm();
    releasePrDrain({ processed: 1, failed: 0 });
    await Promise.all(waitUntil.mock.calls.map(([drain]) => drain));
    const settledAlarm = await state.storage.getAlarm();
    await state.storage.deleteAlarm();
    return {
      before,
      botSessionEventRuns: botSessionEventRuns.count,
      firstAlarm,
      settledAlarm,
      waitUntilCalls: waitUntil.mock.calls.length,
    };
  });

  expect(drainCanonicalPullRequests).toHaveBeenCalledExactlyOnceWith(admin, { limit: 3 });
  expect(result.waitUntilCalls).toBe(1);
  expect(result.botSessionEventRuns).toBe(2);
  // Only the recovery alarm is armed until the drain reports progress.
  expect(result.firstAlarm).toBeGreaterThanOrEqual(result.before + 60_000);
  expect(result.settledAlarm).not.toBeNull();
  expect(result.settledAlarm!).toBeLessThanOrEqual(result.before + 5_000);
});

it("logs redacted errors when a dispatch batch or a background canonical PR drain fails", async () => {
  const bindings = env as unknown as Env;
  const makeTable = (result: { data: unknown[] | null; error: { message: string } | null }) => {
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      order: () => query,
      limit: () => query,
      lte: () => query,
      in: () => query,
      then(resolve: (value: typeof result & { count: number }) => unknown) {
        return Promise.resolve({ ...result, count: result.data?.length ?? 0 }).then(resolve);
      },
    };
    return query;
  };
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const admin = {
    from: vi.fn((table: string) =>
      makeTable(
        table === "worker_dispatches"
          ? { data: null, error: { message: "statement timeout" } }
          : table === "session_pr_sync"
            ? { data: [{ session_id: "sess-1" }], error: null }
            : { data: [], error: null },
      ),
    ),
    rpc,
  };
  vi.mocked(createSupabaseAdminClient).mockReturnValue(admin as never);
  const secret = "ghs_0123456789abcdefghijklmnopqrstuvwxyzAB";
  vi.mocked(drainCanonicalPullRequests).mockRejectedValue(
    new Error(`GitHub request failed: Authorization: Bearer ${secret}`),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    const stub = bindings.DISPATCHER.getByName(`drain-failure-${crypto.randomUUID()}`);
    await runInDurableObject(stub, async (_instance, state) => {
      const waitUntil = vi.spyOn(state, "waitUntil");
      const maintenance = {
        get: vi.fn(async () => ({ status: async () => ({ status: "running" }) })),
        create: vi.fn(async () => ({ id: "maintenance-stub" })),
      };
      const dispatcher = new Dispatcher(state, {
        ...bindings,
        MAINTENANCE: maintenance as unknown as Env["MAINTENANCE"],
        WALLIE_WORKER_DISPATCH_ENABLED: "true",
        WALLIE_WORKER_AUTH_ENABLED: "false",
      });
      await dispatcher.alarm();
      await Promise.all(waitUntil.mock.calls.map(([drain]) => drain));
      await state.storage.deleteAlarm();
    });

    expect(error).toHaveBeenCalledWith("[cloudflare-dispatch] batch failed; recovery alarm armed", {
      error: "Error: Could not load pending dispatches. <- caused by: statement timeout",
    });
    expect(warn).toHaveBeenCalledWith("[cloudflare-dispatch] canonical PR drain deferred", {
      error: expect.stringContaining("Error: GitHub request failed"),
    });
    expect(JSON.stringify([...warn.mock.calls, ...error.mock.calls])).not.toContain(secret);
  } finally {
    warn.mockRestore();
    error.mockRestore();
  }
});

it("emits recovery events from publication adoption, the stall sweep and sandbox reaper", async () => {
  const bindings = env as unknown as Env;
  const settled = { data: [], count: 0, error: null };
  const query: Record<string, unknown> = {
    then: (resolve: (value: typeof settled) => unknown) => Promise.resolve(settled).then(resolve),
  };
  for (const method of [
    "select",
    "eq",
    "in",
    "is",
    "not",
    "order",
    "limit",
    "range",
    "lte",
    "gte",
  ]) {
    query[method] = () => query;
  }
  const rpc = vi.fn(healthyMaintenanceRpc);
  vi.mocked(createSupabaseAdminClient).mockReturnValue({ from: () => query, rpc } as never);
  const attempt = (jobId: string) => ({
    workspaceId: "ws-1",
    sessionId: `session-${jobId}`,
    jobId,
    attemptCount: 1,
    runId: `run-${jobId}`,
  });
  vi.mocked(drainCheckpointPublications).mockResolvedValue({
    adopted: 1,
    failed: 0,
    events: [
      { event: "publication_adoption_recovered", ...attempt("job-3"), publicationAttemptCount: 2 },
    ],
  });
  vi.mocked(sweepStalledRuns).mockResolvedValue(
    stallSweep({
      claimedAttemptKeys: ["job-1:1", "job-2:1"],
      events: [
        { event: "stall_retry", ...attempt("job-1"), reason: "Stalled: no activity" },
        { event: "publication_ack_recovered", ...attempt("job-2") },
      ],
    }),
  );
  vi.mocked(reapOrphanSandboxes).mockResolvedValue(
    sandboxReap({
      stopFailed: 1,
      listFailed: 1,
      events: [
        {
          event: "orphan_stop_failed",
          workspaceId: "ws-1",
          provider: "vercel",
          sandboxId: "sbx-1",
          ageMs: 600_000,
          error: "stop rejected",
        },
        { event: "sandbox_list_failed", workspaceId: "ws-2", provider: "e2b", error: "401" },
      ],
    }),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const id = `maintenance-${crypto.randomUUID()}`;
  const inspection = await introspectWorkflowInstance(bindings.MAINTENANCE, id);
  try {
    await bindings.MAINTENANCE.create({ id, params: { tick: MONITORED_TICK } });
    await inspection.waitForStatus("complete");
    expect(retriedTasks(warn)).toEqual([]);
    const recoveryLines = (spy: typeof warn) =>
      spy.mock.calls.flatMap(([line]) =>
        typeof line === "string" && line.startsWith('{"kind":"wallie.recovery"')
          ? [JSON.parse(line) as Record<string, unknown>]
          : [],
      );
    expect(warn).not.toHaveBeenCalledWith(
      "[cloudflare-maintenance] task will retry next cycle",
      expect.objectContaining({ task: "checkpoint publication" }),
    );
    expect(warn).not.toHaveBeenCalledWith(
      "[cloudflare-maintenance] task will retry next cycle",
      expect.objectContaining({ task: "stall recovery" }),
    );
    expect(warn).not.toHaveBeenCalledWith(
      "[cloudflare-maintenance] task will retry next cycle",
      expect.objectContaining({ task: "sandbox reaping" }),
    );
    expect(recoveryLines(warn)).toEqual([
      expect.objectContaining({
        event: "publication_adoption_recovered",
        level: "warn",
        origin: "cloudflare-maintenance",
        jobId: "job-3",
        publicationAttemptCount: 2,
      }),
      expect.objectContaining({
        event: "stall_retry",
        level: "warn",
        origin: "cloudflare-maintenance",
        jobId: "job-1",
        sessionId: "session-job-1",
      }),
    ]);
    expect(recoveryLines(error)).toEqual([
      expect.objectContaining({
        event: "publication_ack_recovered",
        origin: "cloudflare-maintenance",
        runId: "run-job-2",
      }),
      expect.objectContaining({ event: "stall_rate_high", stalled: 1, attempts: 2, rate: 0.5 }),
      expect.objectContaining({ event: "orphan_stop_failed", sandboxId: "sbx-1" }),
      expect.objectContaining({ event: "sandbox_list_failed", workspaceId: "ws-2" }),
    ]);
  } finally {
    warn.mockRestore();
    error.mockRestore();
    await inspection.dispose();
  }
});
