import {
  DurableObject,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";
import { cloudflareEnvSchema } from "@/env/cloudflare";
import { workerRunCaptureEnvSchema } from "@/env/worker";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { WorkerAttemptDeadlineError } from "@/lib/pipeline/worker-attempt-deadline";
import { ACTIVE_AGENT_JOB_STATUSES } from "@/lib/pipeline/cancel";
import { runClaimedJob } from "@/worker/loop";
import { processClaimedCursorAuthFlow } from "@/lib/cursor/auth-processor";
import { registerWorker, sendHeartbeat, deregisterWorker } from "@/worker/heartbeat";
import {
  dispatchWork,
  CURRENT_DISPATCHER,
  ensureWorkflow,
  EXECUTION_INTERRUPTED,
  recoverAttempt,
  RETIRED_DISPATCHERS,
  WORKER_LOCATION,
  type AttemptParams,
  type AuthParams,
} from "@/worker/cloudflare/dispatch";
import { sweepStalledRuns } from "@/worker/stall-detector";
import { reapOrphanSandboxes } from "@/worker/sandbox-reaper";
import { emitRecoveryEvents, reportStallSweep } from "@/lib/worker/recovery-events";
import { redactedLogError } from "@/lib/worker/log-error";
import {
  monitorRuntimeInvariants,
  RUNTIME_INVARIANT_MONITOR_TICKS,
} from "@/worker/invariant-monitor";
import { reconcileLinearIssueDiscovery } from "@/lib/connectors/linear-discovery";
import { reconcileLinearLinkedOutcomes } from "@/lib/connectors/linear-outcomes";
import { reconcileLinearState } from "@/worker/reconciler";
import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import { drainAcceptedTriageRoute } from "@/lib/factory-workflows/triage-dispatch";
import { drainAuthoredFactoryWorkflowBatch } from "@/lib/factory-workflows/authoring-dispatch";
import { drainFactoryWorkflowRepositoryDeliveries } from "@/lib/factory-workflows/repository-delivery";
import { drainFactoryWorkflowBranches } from "@/lib/factory-workflows/branch-dispatch";
import {
  drainExactFactoryWorkflowReview,
  drainExactFactoryWorkflowReviewRepair,
  expireExactFactoryWorkflowReview,
} from "@/lib/factory-workflows/exact-review-runtime";
import { drainCheckpointPublications } from "@/lib/pipeline/checkpoint-publication";
import { drainAutoApprovedPlanStages } from "@/lib/pipeline/auto-approve-plan";
import { drainSessionPrMerges } from "@/lib/pipeline/pr-merge";
import { refreshProviderModelCatalog } from "@/lib/agent-config/provider-model-catalog-refresh";
import { drainFactoryWorkflowSandboxStops } from "@/lib/factory-workflows/sandbox-stop-drain";
import { drainCheckpointCleanup } from "@/lib/pipeline/checkpoint-cleanup";
import { cleanupRunExports, drainRunExports } from "@/lib/run-exports/worker";
import { cleanupExpiredBotMessageImages } from "@/lib/storage/bot-message-image-cleanup";
import { cleanupExpiredSessionAttachments } from "@/lib/storage/session-attachment-cleanup";
import { drainRunRetention } from "@/lib/run-retention/maintenance";
import { pruneFactoryOAuthCredentials } from "@/lib/factory-oauth/maintenance";
import { pruneFactoryCommandAdmissions } from "@/lib/factory-command-authorization/maintenance";
import { drainFactoryDiagnoses } from "@/lib/factory-diagnosis/worker";
import { createBotSessionEventDrainer, drainBotSessionEvents } from "@/lib/bots/events";
import { createBotTurnPool } from "@/lib/bots/pool";
import { realtimeBotReplyTransport } from "@/lib/bots/reply-stream-publisher";
import { drainBotTurns, findBotTurnWork } from "@/lib/bots/worker";
import { drainFactoryJudges } from "@/lib/factory-evaluations/judge-worker";
import { maintainFactoryEvaluationQueue } from "@/lib/factory-evaluations/maintenance";
import { drainFactoryAutomationOccurrences } from "@/lib/factory-automations/admission-service";
import { reconcileFactoryAutomationSchedules } from "@/lib/factory-automations/schedule-service";
import { reconcileFactoryActionsDelivery } from "@/lib/factory-delivery-commands/actions-maintenance";
import { expireFactoryDeliveryDispatches } from "@/lib/factory-delivery-commands/maintenance";
import { drainFactoryMonitoringIncidents } from "@/lib/factory-monitoring/maintenance";
import { processFactoryFailureCohorts } from "@/lib/factory-failures/maintenance";
import {
  reconcileBenchmarkEvaluations,
  reconcileBenchmarkSchedules,
} from "@/lib/factory-benchmarks/schedule-maintenance";
import {
  processFactoryFlowProjection,
  pruneFactoryAnalyticsExports,
} from "@/lib/factory-outcomes/maintenance";
import { processFactoryScorerSampling } from "@/lib/factory-scorers/sampling-maintenance";
import { processFactoryRoutingCanaryAlerts } from "@/lib/model-routing/canary-alert-maintenance";
import { pruneFactoryEventOutbox } from "@/lib/factory-event-subscriptions/maintenance";
import { requestFactoryEventDispatch } from "@/lib/factory-event-subscriptions/relay";
import { resumePendingWorkspaceDeletions } from "@/lib/workspaces/deletion";
import { drainGitHubConnectorCommentRetries } from "@/features/github/connector-conversation";
import { createGitHubConnectorOutboundAdapter } from "@/features/github/connector-outbound";
import { drainConnectorOutboundDeliveries } from "@/lib/connectors/outbound";
import { drainSlackConnectorEvents } from "@/lib/connectors/slack/intake";
import { drainSlackReviewActionBatch } from "@/lib/connectors/slack/review-actions";
import { createSlackConnectorOutboundAdapter } from "@/lib/connectors/slack/outbound";
import { reconcileGitHubPrVerification } from "@/features/github/pr-verification-service";
import { reconcilePrReadiness } from "@/lib/pipeline/pr-readiness";
import { reconcileReviewReadyHolds } from "@/lib/pipeline/review-ready-hold";
import { createReviewRepairDriver, settleReviewRepairs } from "@/lib/pipeline/review-repair";
import { drainReviewThreadWriteBacks } from "@/lib/pipeline/review-thread-write-back";
import { runMaintenanceStep, type MaintenanceTask } from "./maintenance-steps";

/** `previousTick` is when the pass before this one started; absent on the first pass. */
type MaintenanceParams = { tick: number; previousTick?: number };

export interface Env {
  [key: string]: unknown;
  DISPATCHER: DurableObjectNamespace<Dispatcher>;
  SESSION_ATTEMPT: Workflow<AttemptParams>;
  CURSOR_AUTH: Workflow<AuthParams>;
  MAINTENANCE: Workflow<MaintenanceParams>;
  WALLIE_WORKER_WAKE_SECRET: string;
  WALLIE_WORKER_DISPATCH_ENABLED: string;
  WALLIE_WORKER_AUTH_ENABLED?: string;
}

const enabled = (env: Env) => {
  const config = cloudflareEnvSchema.parse(env);
  return (
    config.WALLIE_WORKER_DISPATCH_ENABLED === "true" || config.WALLIE_WORKER_AUTH_ENABLED === "true"
  );
};
const dispatcher = (env: Env) =>
  env.DISPATCHER.getByName(CURRENT_DISPATCHER, { locationHint: WORKER_LOCATION });
/** How soon the dispatcher looks again while it has work in hand. */
const BUSY_REARM_MS = 2_000;
/** Longest gap between full passes while jobs only run; it bounds how late a bot notice can be. */
const RUNNING_PASS_INTERVAL_MS = 10_000;

export class Dispatcher extends DurableObject<Env> {
  private activeDispatch?: Promise<void>;
  private activePrDrain?: Promise<void>;
  private botTurns?: ReturnType<typeof createBotTurnPool>;
  private botSessionEvents?: ReturnType<typeof createBotSessionEventDrainer>;
  /** Until then an alarm only looks for a due job. In memory: a restart runs a full pass. */
  private nextFullPassAt?: number;

  /** A retired object neither works nor arms an alarm, so its last alarm ends it. */
  private retired() {
    return RETIRED_DISPATCHERS.some((name) =>
      this.ctx.id.equals(this.env.DISPATCHER.idFromName(name)),
    );
  }

  async kick() {
    if (this.retired()) return;
    if (!enabled(this.env)) return;
    this.nextFullPassAt = undefined;
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now() + 1000)
      await this.ctx.storage.setAlarm(Date.now() + 1);
  }

  override async alarm() {
    if (this.retired()) return;
    // RPC wake-ups may arrive while remote APIs are pending. Share one batch
    // without holding blockConcurrencyWhile's 30-second initialization gate.
    if (this.activeDispatch) return this.activeDispatch;
    const batch = this.pass().finally(() => {
      this.activeDispatch = undefined;
    });
    this.activeDispatch = batch;
    return batch;
  }

  /** While jobs only run, one read replaces the full pass unless a queued job is due. */
  private async pass() {
    if (this.nextFullPassAt !== undefined && Date.now() < this.nextFullPassAt) {
      await this.ctx.storage.setAlarm(Math.min(Date.now() + BUSY_REARM_MS, this.nextFullPassAt));
      const due = await createSupabaseAdminClient()
        .from("agent_jobs")
        .select("id")
        .eq("status", "queued")
        .or(`scheduled_at.is.null,scheduled_at.lte.${new Date().toISOString()}`)
        .limit(1);
      // A failed read must not hide a due job: let the full pass try to claim.
      if (!due.error && !due.data.length) return;
    }
    this.nextFullPassAt = undefined;
    await this.dispatch();
  }

  private async dispatch() {
    if (!enabled(this.env)) return;
    // Keep a recovery alarm even when a database/API call fails or hangs.
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    const config = cloudflareEnvSchema.parse(this.env);
    const admin = createSupabaseAdminClient();
    const maintenance =
      config.WALLIE_WORKER_DISPATCH_ENABLED === "true"
        ? this.maintain().catch((error: unknown) => {
            console.error("[cloudflare-dispatch] maintenance failed; recovery alarm armed", {
              error: redactedLogError(error),
            });
          })
        : undefined;
    // An undelivered attempt is a running job that has not started: retry it soon.
    let deliveryIncomplete = true;
    try {
      const result = await dispatchWork(
        admin,
        { attempts: this.env.SESSION_ATTEMPT, auth: this.env.CURSOR_AUTH },
        {
          maxConcurrent: config.WORKER_MAX_CONCURRENT_JOBS,
          timeoutMs: config.WORKER_JOB_TIMEOUT_MS,
          dispatchJobs: config.WALLIE_WORKER_DISPATCH_ENABLED === "true",
        },
      );
      deliveryIncomplete = result.failed > 0;
      if (result.delivered || result.failed) console.log("[cloudflare-dispatch] batch", result);
    } catch (error) {
      console.error("[cloudflare-dispatch] batch failed; recovery alarm armed", {
        error: redactedLogError(error),
      });
    }
    await maintenance;
    const active = await admin
      .from("agent_jobs")
      .select("id")
      .in("status", [...ACTIVE_AGENT_JOB_STATUSES])
      .limit(1);
    const auth = await admin
      .from("cursor_auth_flows")
      .select("id")
      .in("status", ["starting", "processing", "prompted"])
      .limit(1);
    // Pending canonical PR work should settle in seconds, not wait for the next
    // 60-second maintenance tick. Run the durable outbox now; the drain re-arms
    // soon if it made progress. A due row alone must not: the claim can skip it
    // for as long as its session is ineligible (archived, for example).
    // Dispatch-only: auth-only mode must not publish PRs while agent work is
    // intentionally paused. The drain runs as a tracked background task so a
    // slow GitHub call cannot keep the dispatcher from waking queued jobs.
    const duePrSync =
      config.WALLIE_WORKER_DISPATCH_ENABLED === "true"
        ? await admin
            .from("session_pr_sync")
            .select("session_id")
            .in("status", ["pending", "error"])
            .lte("next_attempt_at", new Date().toISOString())
            .limit(1)
        : undefined;
    // A member is waiting for a bot's reply: run bot turns from the dispatcher,
    // not the 60-second maintenance workflow, and re-arm soon while any remain
    // queued. A running turn whose lease expired counts as work too: the claim
    // probe is what recovers it. Dispatch-only, like the PR drain.
    const botTurnWork =
      config.WALLIE_WORKER_DISPATCH_ENABLED === "true" ? await findBotTurnWork(admin) : undefined;
    // A failed read must not pass for idle work. The recovery alarm armed above
    // still fires; only the faster re-arm and the immediate PR drain are lost.
    for (const [read, result] of [
      ["active jobs", active],
      ["Cursor sign-ins", auth],
      ["due canonical PRs", duePrSync],
      ["bot turns", botTurnWork],
    ] as const) {
      if (result?.error)
        console.warn("[cloudflare-dispatch] wake-up check failed; recovery alarm armed", {
          read,
          error: result.error.message,
        });
    }
    if (duePrSync?.data?.length) this.drainPendingPullRequests(admin);
    // Re-arm fast for bot turns only while one runs or was just claimed: a
    // queued turn whose bot is archived or whose owner left is never claimable
    // and must not keep the dispatcher on a 2-second loop.
    const botTurnsBusy = this.botTurns?.busy() ?? false;
    if (botTurnWork?.queued || botTurnWork?.expired) this.runBotTurns(admin);
    // Session-event notices (no model call) drain on every dispatch, so they
    // follow job activity within about 10 seconds and otherwise the per-minute alarm.
    // Re-arm fast while the last drain left events behind. Dispatch-only.
    const botEventsPending = this.botSessionEvents?.hasMore() ?? false;
    if (config.WALLIE_WORKER_DISPATCH_ENABLED === "true") this.drainBotSessionEvents(admin);
    const jobsActive =
      config.WALLIE_WORKER_DISPATCH_ENABLED === "true" && Boolean(active.data?.length);
    const fullPassSoon =
      (jobsActive && deliveryIncomplete) ||
      auth.data?.length ||
      (botTurnWork?.queued && botTurnsBusy) ||
      botEventsPending;
    if (!jobsActive && !fullPassSoon) return;
    const rearmAt = Date.now() + BUSY_REARM_MS;
    // A kick that arrived during this pass already armed a sooner, full one.
    const armed = await this.ctx.storage.getAlarm();
    if (armed !== null && armed <= rearmAt) return;
    // A running job needs nothing from a full pass: its Workflow kicks when it ends.
    if (!fullPassSoon) this.nextFullPassAt = Date.now() + RUNNING_PASS_INTERVAL_MS;
    await this.ctx.storage.setAlarm(rearmAt);
  }

  private drainPendingPullRequests(admin: ReturnType<typeof createSupabaseAdminClient>) {
    if (this.activePrDrain) return;
    this.activePrDrain = drainCanonicalPullRequests(admin, { limit: 3 })
      .then(
        ({ processed, failed }) => processed + failed > 0,
        (error: unknown) => {
          console.warn("[cloudflare-dispatch] canonical PR drain deferred", {
            error: redactedLogError(error),
          });
          return false;
        },
      )
      .then(async (progressed) => {
        // Clear first, so the pass armed below can start the next drain.
        this.activePrDrain = undefined;
        // After an empty drain, the recovery alarm is soon enough.
        if (!progressed) return;
        // Only a full pass starts a drain, even while jobs run.
        this.nextFullPassAt = undefined;
        const soon = Date.now() + BUSY_REARM_MS;
        const alarm = await this.ctx.storage.getAlarm();
        if (alarm === null || alarm > soon) await this.ctx.storage.setAlarm(soon);
      });
    this.ctx.waitUntil(this.activePrDrain);
  }

  private runBotTurns(admin: ReturnType<typeof createSupabaseAdminClient>) {
    this.botTurns ??= createBotTurnPool({
      drain: (options) =>
        drainBotTurns(admin, "workerd", {
          ...options,
          replyStream: realtimeBotReplyTransport(admin),
        }),
      track: (run) =>
        this.ctx.waitUntil(
          run().catch((error: unknown) => {
            console.warn("[cloudflare-dispatch] bot turn deferred", {
              error: redactedLogError(error),
            });
          }),
        ),
    });
    this.botTurns.fill();
  }

  private drainBotSessionEvents(admin: ReturnType<typeof createSupabaseAdminClient>) {
    this.botSessionEvents ??= createBotSessionEventDrainer({
      drain: () => drainBotSessionEvents(admin, "workerd"),
      // A notice may have queued a brief turn: run it now, as the Node worker
      // does, instead of at the next dispatch (up to a minute away).
      onNotices: () => this.runBotTurns(admin),
      track: (run) =>
        this.ctx.waitUntil(
          run().catch((error: unknown) => {
            console.warn("[cloudflare-dispatch] bot session events deferred", {
              error: redactedLogError(error),
            });
          }),
        ),
    });
    this.botSessionEvents.run();
  }

  private async maintain() {
    const previous = await this.ctx.storage.get<string>("maintenance");
    const previousTick = previous ? Number(previous.split("-").at(-1)) : undefined;
    if (previous && previousTick !== undefined) {
      try {
        const status = await (await this.env.MAINTENANCE.get(previous)).status();
        if (!["complete", "errored", "terminated"].includes(status.status)) return;
      } catch {
        await ensureWorkflow(this.env.MAINTENANCE, previous, { tick: previousTick });
        return;
      }
    }
    const tick = Math.floor(Date.now() / 60_000);
    const id = `maintenance-${tick}`;
    if (previous === id) return;
    await this.ctx.storage.put("maintenance", id);
    await ensureWorkflow(this.env.MAINTENANCE, id, { tick, previousTick });
  }
}

/** Only an Error's name and message leave a step, so put the redacted reason in the message. */
function withFailureReason<T>(work: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Error && error.cause === undefined) throw error;
      throw new Error(redactedLogError(error).replace(/^Error: /, ""), { cause: error });
    }
  };
}

export class SessionAttemptWorkflow extends WorkflowEntrypoint<Env, AttemptParams> {
  override async run(event: WorkflowEvent<AttemptParams>, step: WorkflowStep) {
    const { jobId, attemptCount, workflowId } = event.payload;
    if (workflowId !== event.instanceId) throw new Error("Workflow identity mismatch.");
    const { WALLIE_ORDERED_RUN_CAPTURE_ENABLED: captureOrderedEvents } =
      workerRunCaptureEnvSchema.parse(this.env);
    const admin = createSupabaseAdminClient();
    let failure: WorkerAttemptDeadlineError | string | undefined;
    try {
      const execution = await step.do(
        "execute captured attempt",
        // The dispatch deadline bounds the attempt; this is only its ceiling.
        { retries: { limit: 0, delay: "1 second" }, timeout: "24 hours" },
        withFailureReason(async () => {
          const dispatch = await admin
            .from("worker_dispatches")
            .select("deadline_at")
            .eq("job_id", jobId)
            .eq("attempt_count", attemptCount)
            .eq("workflow_id", workflowId)
            .single();
          if (dispatch.error)
            throw new Error("Attempt dispatch is unavailable.", { cause: dispatch.error });
          const deadlineMs = Date.parse(dispatch.data.deadline_at);
          if (deadlineMs <= Date.now()) return "deadline_elapsed";
          const claim = await admin.rpc("begin_worker_dispatch", {
            p_job_id: jobId,
            p_attempt_count: attemptCount,
            p_workflow_id: workflowId,
          });
          if (claim.error)
            throw new Error("Could not fence attempt execution.", { cause: claim.error });
          if (!claim.data) {
            if (deadlineMs <= Date.now()) return "deadline_elapsed";
            throw new Error("Attempt execution was already started or expired.");
          }
          const job = await admin
            .from("agent_jobs")
            .select("*")
            .eq("id", jobId)
            .eq("attempt_count", attemptCount)
            .eq("status", "running")
            .single();
          if (job.error)
            throw new Error("Captured attempt is no longer current.", { cause: job.error });
          const remaining = deadlineMs - Date.now();
          if (remaining <= 0) return "deadline_elapsed";
          const workerId = `cloudflare-${workflowId}`;
          const heartbeats = new Set<Promise<void>>();
          await registerWorker(admin, workerId);
          const heartbeat = () => {
            const task = sendHeartbeat(admin, workerId, [{ jobId, attemptCount }])
              .catch((error: unknown) =>
                console.warn("[cloudflare-attempt] heartbeat unavailable", {
                  jobId,
                  attemptCount,
                  error: redactedLogError(error),
                }),
              )
              .finally(() => heartbeats.delete(task));
            heartbeats.add(task);
          };
          const timer = setInterval(heartbeat, 10_000);
          try {
            await sendHeartbeat(admin, workerId, [{ jobId, attemptCount }]);
            await runClaimedJob(admin, job.data, {
              captureOrderedEvents,
              timeoutMs: remaining,
              deadlineAt: dispatch.data.deadline_at,
              workerRuntime: "workerd",
            });
          } finally {
            clearInterval(timer);
            await Promise.allSettled(heartbeats);
            await deregisterWorker(admin, workerId);
          }
          return undefined;
        }),
      );
      if (execution === "deadline_elapsed")
        failure = new WorkerAttemptDeadlineError(
          "Worker attempt deadline expired before execution.",
        );
    } catch (error) {
      console.warn("[cloudflare-attempt] execution interrupted", {
        jobId,
        attemptCount,
        error: redactedLogError(error),
      });
      failure = EXECUTION_INTERRUPTED;
    }
    if (failure) {
      const disposition = failure;
      await step.do(
        "recover captured attempt",
        {
          timeout: "30 seconds",
          retries: { limit: 3, delay: "2 seconds", backoff: "exponential" },
        },
        () => recoverAttempt(admin, jobId, attemptCount, disposition),
      );
    }
    await step.do("wake dispatcher", () => dispatcher(this.env).kick());
  }
}

export class CursorAuthWorkflow extends WorkflowEntrypoint<Env, AuthParams> {
  override async run(event: WorkflowEvent<AuthParams>, step: WorkflowStep) {
    const { flowId, claimToken, workflowId } = event.payload;
    if (workflowId !== event.instanceId) throw new Error("Workflow identity mismatch.");
    await step.do(
      "process claimed sign-in",
      { timeout: "15 minutes", retries: { limit: 0, delay: "1 second" } },
      withFailureReason(async () => {
        const admin = createSupabaseAdminClient();
        const claim = await admin
          .from("worker_auth_dispatches")
          .update({ execution_started_at: new Date().toISOString() })
          .eq("flow_id", flowId)
          .eq("claim_token", claimToken)
          .eq("workflow_id", workflowId)
          .is("execution_started_at", null)
          .select("flow_id")
          .maybeSingle();
        if (claim.error) throw new Error("Could not fence Cursor sign-in.", { cause: claim.error });
        if (!claim.data) return;
        const flow = await admin
          .from("cursor_auth_flows")
          .select("id, expires_at")
          .eq("id", flowId)
          .eq("claimed_by", claimToken)
          .in("status", ["processing", "prompted"])
          .gt("expires_at", new Date().toISOString())
          .maybeSingle();
        if (flow.error) throw new Error("Could not load Cursor sign-in.", { cause: flow.error });
        if (flow.data) await processClaimedCursorAuthFlow(admin, flow.data, claimToken);
      }),
    );
    await step.do("wake dispatcher", () => dispatcher(this.env).kick());
  }
}

export class MaintenanceWorkflow extends WorkflowEntrypoint<Env, MaintenanceParams> {
  override async run(event: WorkflowEvent<MaintenanceParams>, step: WorkflowStep) {
    const admin = createSupabaseAdminClient();
    // Cloudflare bills each step, so tasks share a few. Recovery comes before cleanup and connectors.
    const checkpoints: MaintenanceTask[] = [
      [
        "queue health",
        async () => {
          const queue = await admin
            .from("agent_jobs")
            .select("created_at", { count: "exact" })
            .eq("status", "queued")
            .order("created_at")
            .limit(1);
          if (queue.error)
            throw new Error("Could not inspect queue health.", { cause: queue.error });
          console.log("[cloudflare-maintenance] queue health", {
            queuedJobs: queue.count ?? 0,
            oldestQueueAgeMs: queue.data[0]
              ? Math.max(0, Date.now() - Date.parse(queue.data[0].created_at))
              : 0,
          });
        },
      ],
      [
        "checkpoint publication",
        async () => {
          const result = await drainCheckpointPublications(admin);
          emitRecoveryEvents(result.events, { origin: "cloudflare-maintenance" });
        },
      ],
    ];
    const workflows: MaintenanceTask[] = [
      ["accepted triage route", () => drainAcceptedTriageRoute(admin)],
      ["authored workflow entry", () => drainAuthoredFactoryWorkflowBatch(admin)],
      ["workflow branches", () => drainFactoryWorkflowBranches(admin)],
      ["workflow repository delivery", () => drainFactoryWorkflowRepositoryDeliveries(admin)],
      ["exact workflow review", () => drainExactFactoryWorkflowReview(admin)],
      ["exact workflow review repair", () => drainExactFactoryWorkflowReviewRepair(admin)],
      ["expired workflow review", () => expireExactFactoryWorkflowReview(admin)],
    ];
    const pullRequests: MaintenanceTask[] = [
      ["canonical PR", () => drainCanonicalPullRequests(admin)],
      ["plan auto-approval", () => drainAutoApprovedPlanStages(admin)],
      [
        "PR merge",
        async () => {
          const result = await drainSessionPrMerges(admin);
          if (result.claimed > 0) console.log("[cloudflare-maintenance] PR merge", result);
        },
      ],
      ["GitHub PR verification", () => reconcileGitHubPrVerification(admin)],
      [
        "PR readiness",
        async () => {
          const result = await reconcilePrReadiness(admin);
          console.log("[cloudflare-maintenance] PR readiness", result);
        },
      ],
      [
        "automatic repair settle",
        async () => {
          const settled = await settleReviewRepairs(admin);
          console.log("[cloudflare-maintenance] automatic repairs settled", settled);
        },
      ],
      [
        "review thread write-back",
        async () => {
          const result = await drainReviewThreadWriteBacks(admin);
          console.log("[cloudflare-maintenance] review thread write-back", result);
        },
      ],
      [
        "review-ready holds",
        async () => {
          const result = await reconcileReviewReadyHolds(admin, {
            repair: createReviewRepairDriver(admin),
          });
          console.log("[cloudflare-maintenance] review-ready holds", result);
        },
      ],
    ];
    const recovery: MaintenanceTask[] = [
      [
        "stall recovery",
        async () => {
          // Each maintenance instance is fresh, so the stall rate covers this sweep only.
          const result = await sweepStalledRuns(admin, 900_000);
          reportStallSweep(result, { origin: "cloudflare-maintenance" });
        },
      ],
      ["benchmark schedules", () => reconcileBenchmarkSchedules(admin)],
      ["benchmark evaluations", () => reconcileBenchmarkEvaluations(admin)],
      ["checkpoint cleanup", () => drainCheckpointCleanup(admin)],
      ["workflow sandbox stops", () => drainFactoryWorkflowSandboxStops(admin)],
      [
        "model catalog refresh",
        async () => {
          // Leased in the database: at most one fetch every 12 hours across runners.
          const result = await refreshProviderModelCatalog(admin);
          if (result.status !== "skipped")
            console.log("[cloudflare-maintenance] model catalog refresh", result);
        },
      ],
      ["Linear reconciliation", () => reconcileLinearState(admin)],
      [
        "sandbox reaping",
        async () => {
          const result = await reapOrphanSandboxes(admin);
          emitRecoveryEvents(result.events, { origin: "cloudflare-maintenance" });
        },
      ],
    ];
    const upkeep: MaintenanceTask[] = [
      [
        "attachment cleanup",
        async () => {
          const result = await cleanupExpiredSessionAttachments(admin);
          if (result.failed > 0)
            console.warn("[cloudflare-maintenance] attachment cleanup", result);
        },
      ],
      [
        "bot image cleanup",
        async () => {
          const result = await cleanupExpiredBotMessageImages(admin);
          if (result.failed > 0) console.warn("[cloudflare-maintenance] bot image cleanup", result);
        },
      ],
      ["run retention", () => drainRunRetention(admin)],
      ["OAuth credential cleanup", () => pruneFactoryOAuthCredentials(admin)],
      ["factory command cleanup", () => pruneFactoryCommandAdmissions(admin)],
      ["factory event delivery", () => requestFactoryEventDispatch(this.env)],
      ["factory event outbox cleanup", () => pruneFactoryEventOutbox(admin)],
      ["workspace cleanup", () => resumePendingWorkspaceDeletions(admin)],
      // Later tasks and the next cycle wait for this one, so it gets a shorter slice than on Node.
      ["factory flow projection", () => processFactoryFlowProjection(admin, { sliceMs: 10_000 })],
      ["factory scorer sampling", () => processFactoryScorerSampling(admin)],
      ["factory evaluation queue", () => maintainFactoryEvaluationQueue(admin)],
      ["factory failure cohorts", () => processFactoryFailureCohorts(admin)],
      ["routing canary alerts", () => processFactoryRoutingCanaryAlerts(admin)],
      ["analytics export cleanup", () => pruneFactoryAnalyticsExports(admin)],
      // Later tasks and the next cycle wait for this one, so it gets a shorter slice than on Node.
      ["run exports", () => drainRunExports(admin, { sliceMs: 20_000 })],
      ["run export cleanup", () => cleanupRunExports(admin)],
      ["factory automation schedules", () => reconcileFactoryAutomationSchedules(admin)],
      ["factory automation occurrences", () => drainFactoryAutomationOccurrences(admin)],
      ["factory delivery dispatch expiry", () => expireFactoryDeliveryDispatches(admin)],
      [
        "GitHub Actions delivery",
        async () => {
          const result = await reconcileFactoryActionsDelivery(admin);
          if (result.failed > 0)
            console.warn("[cloudflare-maintenance] GitHub Actions delivery", result);
        },
      ],
      ["factory monitoring incidents", () => drainFactoryMonitoringIncidents(admin)],
    ];
    // One cycle a minute: drain a backlog, but let the rest of the cycle run soon.
    const outboundOptions = { budgetMs: 10_000 };
    const connectors: MaintenanceTask[] = [
      ["GitHub deferred comments", () => drainGitHubConnectorCommentRetries(admin)],
      [
        "Slack connector inbox",
        async () => {
          // Drain bursts through bounded batches so later maintenance steps still run.
          for (let batch = 0; batch < 8; batch++) {
            if (!(await drainSlackConnectorEvents(admin))) break;
          }
        },
      ],
      [
        "Slack review actions",
        async () => {
          for (let batch = 0; batch < 8; batch++) {
            if (!(await drainSlackReviewActionBatch(admin)).hasMore) break;
          }
        },
      ],
      [
        "Slack connector outbox",
        () =>
          drainConnectorOutboundDeliveries(
            admin,
            createSlackConnectorOutboundAdapter(admin),
            outboundOptions,
          ),
      ],
      [
        "GitHub connector outbound",
        () =>
          drainConnectorOutboundDeliveries(
            admin,
            createGitHubConnectorOutboundAdapter(admin),
            outboundOptions,
          ),
      ],
      ["Linear issue discovery", () => reconcileLinearIssueDiscovery(admin)],
      ["Linear linked outcomes", () => reconcileLinearLinkedOutcomes(admin, outboundOptions)],
      [
        "runtime invariant monitor",
        async () => {
          const { tick, previousTick = tick - 1 } = event.payload;
          // A long pass skips ticks: run when a multiple passed since the previous pass started.
          const interval = (at: number) => Math.floor(at / RUNTIME_INVARIANT_MONITOR_TICKS);
          if (interval(tick) === interval(previousTick)) return;
          await monitorRuntimeInvariants(admin);
        },
      ],
    ];
    await runMaintenanceStep(step, "publish checkpoints", checkpoints);
    await runMaintenanceStep(step, "advance workflows", workflows);
    await runMaintenanceStep(step, "advance pull requests", pullRequests);
    await runMaintenanceStep(step, "recover runs and sandboxes", recovery);
    await runMaintenanceStep(step, "clean up and run factory work", upkeep);
    await runMaintenanceStep(step, "run connectors", connectors);
    await step.do("wake dispatcher", () => dispatcher(this.env).kick());
    const modelTasks: MaintenanceTask[] = [
      ["factory judges", () => drainFactoryJudges(admin, "workerd")],
      ["factory diagnosis", () => drainFactoryDiagnoses(admin, "workerd")],
    ];
    for (const [task, run] of modelTasks) {
      try {
        await step.do(
          `run ${task}`,
          { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } },
          async () => void (await run()),
        );
      } catch (error) {
        console.warn("[cloudflare-maintenance] task will retry next cycle", {
          task,
          error: redactedLogError(error),
        });
      }
    }
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.pathname !== "/internal/wake") return new Response(null, { status: 404 });
    if (request.method !== "POST")
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const supplied = Buffer.from(request.headers.get("Authorization") ?? "");
    const expected = Buffer.from(`Bearer ${env.WALLIE_WORKER_WAKE_SECRET ?? ""}`);
    if (
      !env.WALLIE_WORKER_WAKE_SECRET ||
      env.WALLIE_WORKER_WAKE_SECRET.length < 32 ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      return new Response(null, { status: 401 });
    if (enabled(env)) await dispatcher(env).kick();
    return new Response(null, { status: 202 });
  },
  async scheduled(_controller: ScheduledController, env: Env) {
    if (enabled(env)) await dispatcher(env).kick();
  },
} satisfies ExportedHandler<Env>;
