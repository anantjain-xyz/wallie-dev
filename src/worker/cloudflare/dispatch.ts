import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_WORKER_JOB_TIMEOUT_MS } from "@/env/worker";
import { DEFAULT_WORKSPACE_CONCURRENCY_LIMIT } from "@/lib/agent-config/contracts";
import { WorkerAttemptDeadlineError } from "@/lib/pipeline/worker-attempt-deadline";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { redactedLogError } from "@/lib/worker/log-error";
import { emitRecoveryEvents } from "@/lib/worker/recovery-events";

type AdminClient = SupabaseClient<Database>;
export type JobDispatch = Tables<"worker_dispatches">;
export type AuthDispatch = Tables<"worker_auth_dispatches">;
/** Western North America, next to the Supabase database. A best-effort placement hint. */
export const WORKER_LOCATION = "wnam";
/**
 * A Durable Object never moves, and only its first lookup honors a location hint,
 * so a new location needs a new name. Every name that was ever current must stay
 * in RETIRED_DISPATCHERS: a dispatcher re-arms its own alarm, so one left out
 * keeps dispatching beside the current one. To go back, swap the two values; see
 * docs/deployment/cloudflare-worker.md#dispatcher-location.
 */
export const CURRENT_DISPATCHER = "production-wnam";
export const RETIRED_DISPATCHERS = ["production"];
export interface WorkflowBinding<Params> {
  create(input: {
    id: string;
    params: Params;
    locationHint: typeof WORKER_LOCATION;
  }): Promise<unknown>;
  get(id: string): Promise<{ status(): Promise<{ status: string }> }>;
}
/** Saved as a run's error, so internal.terminal_run_failure must recognize it. */
export const EXECUTION_INTERRUPTED = "Cloudflare execution interrupted or reached its deadline.";
export type AttemptParams = { jobId: string; attemptCount: number; workflowId: string };
export type AuthParams = { flowId: string; claimToken: string; workflowId: string };

/** A create timeout is ambiguous: inspect the same ID before acknowledging it. */
export async function ensureWorkflow<Params>(
  binding: WorkflowBinding<Params>,
  id: string,
  params: Params,
) {
  try {
    await binding.create({ id, params, locationHint: WORKER_LOCATION });
  } catch (createError) {
    let status: { status: string };
    try {
      status = await (await binding.get(id)).status();
    } catch (lookupError) {
      throw new Error(
        `Workflow delivery is unconfirmed: ${redactedLogError(createError)}; its lookup failed.`,
        { cause: lookupError },
      );
    }
    if (status.status === "unknown")
      throw new Error("Workflow delivery is unconfirmed.", { cause: createError });
  }
}

async function loadInterruptedJob(admin: AdminClient, jobId: string) {
  const { data, error } = await admin
    .from("agent_jobs")
    .select("workspace_id")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw new Error("Could not inspect interrupted job.", { cause: error });
  return data;
}

export async function recoverAttempt(
  admin: AdminClient,
  jobId: string,
  attemptCount: number,
  failure: string | WorkerAttemptDeadlineError,
) {
  // A runless failure may race start. Retry the lookup once, preserving the
  // exact attempt throughout, as in the Node supervisor.
  for (let lookup = 0; lookup < 2; lookup++) {
    const { data: run, error } = await admin
      .from("agent_runs")
      .select("id, status, source_recovery_required, workspace_id, session_id")
      .eq("agent_job_id", jobId)
      .eq("attempt_count", attemptCount)
      .maybeSingle();
    if (error) throw new Error("Could not inspect interrupted attempt.", { cause: error });
    if (run?.status === "success") {
      const result = await admin.rpc("complete_session_job_attempt", {
        p_job_id: jobId,
        p_attempt_count: attemptCount,
        p_run_id: run.id,
      });
      if (result.error)
        throw new Error("Could not acknowledge published attempt.", { cause: result.error });
      // The attempt published but its execution never acknowledged it: the
      // Workflow was interrupted mid-protocol, as in the stall sweep.
      if (result.data === true)
        emitRecoveryEvents(
          [
            {
              event: "publication_ack_recovered",
              workspaceId: run.workspace_id,
              sessionId: run.session_id,
              jobId,
              attemptCount,
              runId: run.id,
            },
          ],
          { origin: "cloudflare-dispatch" },
        );
      return;
    }
    const deadlineElapsed = failure instanceof WorkerAttemptDeadlineError;
    let maxRetries = 3;
    if (!deadlineElapsed) {
      // An attempt interrupted before it started has no run to name its workspace.
      const owner = run ?? (await loadInterruptedJob(admin, jobId));
      const config =
        owner &&
        (await admin
          .from("workspace_agent_config")
          .select("value_json")
          .eq("workspace_id", owner.workspace_id)
          .eq("key", "max_retries")
          .maybeSingle());
      if (config?.error) throw new Error("Could not load retry policy.", { cause: config.error });
      if (typeof config?.data?.value_json === "number") maxRetries = config.data.value_json;
    }
    // Interruption can follow a committed publication intent whose response was
    // lost. Let the transaction guard preserve it until its original deadline.
    const identity = {
      p_job_id: jobId,
      p_attempt_count: attemptCount,
      p_run_id: run?.id,
      p_error: deadlineElapsed ? failure.message : failure,
    };
    const result = deadlineElapsed
      ? await admin.rpc("fail_deadline_session_job_attempt", identity)
      : await admin.rpc("fail_stalled_session_job_attempt", {
          ...identity,
          p_retry: !run?.source_recovery_required,
          p_max_retries: maxRetries,
        });
    if (result.error)
      throw new Error("Could not recover interrupted attempt.", { cause: result.error });
    if (run || result.data !== "stale") return;
  }
}

export async function dispatchWork(
  admin: AdminClient,
  bindings: {
    attempts: WorkflowBinding<AttemptParams>;
    auth: WorkflowBinding<AuthParams>;
  },
  config: { maxConcurrent: number; timeoutMs: number; dispatchJobs?: boolean },
) {
  let delivered = 0;
  let failed = 0;
  const deliverJob = async (dispatch: JobDispatch) => {
    const { data: job, error } = await admin
      .from("agent_jobs")
      .select("status, attempt_count")
      .eq("id", dispatch.job_id)
      .maybeSingle();
    if (error) throw new Error("Could not inspect dispatch ownership.", { cause: error });
    if (job?.status !== "running" || job.attempt_count !== dispatch.attempt_count) {
      const obsolete = await admin
        .from("worker_dispatches")
        .delete()
        .eq("job_id", dispatch.job_id)
        .eq("attempt_count", dispatch.attempt_count);
      if (obsolete.error)
        throw new Error("Could not discard obsolete dispatch.", { cause: obsolete.error });
      return;
    }
    if (Date.parse(dispatch.deadline_at) <= Date.now()) {
      await recoverAttempt(
        admin,
        dispatch.job_id,
        dispatch.attempt_count,
        new WorkerAttemptDeadlineError("Worker attempt deadline expired before dispatch."),
      );
      return;
    }
    await ensureWorkflow(bindings.attempts, dispatch.workflow_id, {
      jobId: dispatch.job_id,
      attemptCount: dispatch.attempt_count,
      workflowId: dispatch.workflow_id,
    });
    const { error: ackError } = await admin
      .from("worker_dispatches")
      .update({ dispatched_at: new Date().toISOString() })
      .eq("job_id", dispatch.job_id)
      .eq("attempt_count", dispatch.attempt_count);
    if (ackError) throw new Error("Could not acknowledge workflow dispatch.", { cause: ackError });
    delivered++;
  };
  const safely = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      failed++;
      console.warn("[cloudflare-dispatch] delivery will retry", {
        error: redactedLogError(error),
      });
    }
  };
  if (config.dispatchJobs !== false) {
    const pending = await admin
      .from("worker_dispatches")
      .select("*")
      .is("dispatched_at", null)
      .order("created_at")
      .limit(100);
    if (pending.error)
      throw new Error("Could not load pending dispatches.", { cause: pending.error });
    for (const dispatch of pending.data ?? []) await safely(() => deliverJob(dispatch));
    let timeoutMs = config.timeoutMs;
    const claim = () =>
      admin.rpc("claim_next_worker_dispatch", {
        p_max_concurrent: config.maxConcurrent,
        p_default_workspace_limit: DEFAULT_WORKSPACE_CONCURRENCY_LIMIT,
        p_timeout_ms: timeoutMs,
        accept_benchmark_trials: true,
      });
    for (let slot = 0; slot < config.maxConcurrent; slot++) {
      let claimed = await claim();
      // A database that predates the 24-hour ceiling rejects a longer deadline.
      // Keep dispatching at the portable one until its migration is applied.
      if (
        claimed.error?.message === "Invalid worker dispatch limits" &&
        timeoutMs > DEFAULT_WORKER_JOB_TIMEOUT_MS
      ) {
        console.warn("[cloudflare-dispatch] database rejects the configured attempt deadline");
        timeoutMs = DEFAULT_WORKER_JOB_TIMEOUT_MS;
        claimed = await claim();
      }
      if (claimed.error)
        throw new Error("Could not claim workflow dispatch.", { cause: claimed.error });
      const dispatch = claimed.data?.[0];
      if (!dispatch) break;
      await safely(() => deliverJob(dispatch));
    }
  }

  const deliverAuth = async (dispatch: AuthDispatch) => {
    const current = await admin
      .from("cursor_auth_flows")
      .select("claimed_by, status, expires_at")
      .eq("id", dispatch.flow_id)
      .maybeSingle();
    if (current.error)
      throw new Error("Could not inspect auth dispatch.", { cause: current.error });
    if (
      current.data?.claimed_by !== dispatch.claim_token ||
      !["processing", "prompted"].includes(current.data.status) ||
      Date.parse(current.data.expires_at) <= Date.now()
    ) {
      const obsolete = await admin
        .from("worker_auth_dispatches")
        .delete()
        .eq("flow_id", dispatch.flow_id)
        .eq("claim_token", dispatch.claim_token);
      if (obsolete.error)
        throw new Error("Could not discard obsolete auth dispatch.", { cause: obsolete.error });
      return;
    }
    await ensureWorkflow(bindings.auth, dispatch.workflow_id, {
      flowId: dispatch.flow_id,
      claimToken: dispatch.claim_token,
      workflowId: dispatch.workflow_id,
    });
    const ack = await admin
      .from("worker_auth_dispatches")
      .update({ dispatched_at: new Date().toISOString() })
      .eq("flow_id", dispatch.flow_id)
      .eq("claim_token", dispatch.claim_token);
    if (ack.error) throw new Error("Could not acknowledge auth dispatch.", { cause: ack.error });
  };
  const authPending = await admin
    .from("worker_auth_dispatches")
    .select("*")
    .is("dispatched_at", null)
    .order("created_at")
    .limit(20);
  if (authPending.error)
    throw new Error("Could not load auth dispatches.", { cause: authPending.error });
  for (const dispatch of authPending.data ?? []) await safely(() => deliverAuth(dispatch));
  for (let slot = 0; slot < 4; slot++) {
    const claimed = await admin.rpc("claim_next_worker_auth_dispatch");
    if (claimed.error) throw new Error("Could not claim Cursor sign-in.", { cause: claimed.error });
    const dispatch = claimed.data?.[0];
    if (!dispatch) break;
    await safely(() => deliverAuth(dispatch));
  }
  return { delivered, failed };
}
