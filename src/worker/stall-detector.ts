import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";
import { ACTIVE_AGENT_RUN_STATUSES, stopRunSandbox } from "@/lib/pipeline/cancel";
import type { SandboxConnection } from "@/lib/sandbox/types";
import { redactedLogError } from "@/lib/worker/log-error";
import {
  attemptKey,
  type RecoveryEvent,
  type SweepIncompleteReason,
} from "@/lib/worker/recovery-events";

type AdminClient = SupabaseClient<Database>;
const PAGE_SIZE = 100;
const FRESH_WORKER_HEARTBEAT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 3;
const CLAIMED_AGENT_JOB_STATUSES = ["started", "running"] as const;
const RUNLESS_STALL_REASON = "Stalled: claimed job has no execution for this attempt";

type RecoveryRun = Pick<
  Tables<"agent_runs">,
  | "agent_job_id"
  | "attempt_count"
  | "created_at"
  | "id"
  | "last_activity_at"
  | "source_recovery_required"
  | "sandbox_id"
  | "sandbox_connection_revision"
  | "sandbox_provider"
  | "sandbox_vercel_project_id"
  | "sandbox_vercel_team_id"
  | "status"
  | "workspace_id"
>;
type ClaimedJob = Pick<
  Tables<"agent_jobs">,
  "attempt_count" | "created_at" | "id" | "session_id" | "started_at" | "workspace_id"
>;

/** Per-sweep tallies, so callers can compute rates across sweeps. */
export interface StallSweepCounts {
  /** Claimed (started or running) attempts the sweep loaded: the stall-rate denominator. */
  claimedAttempts: number;
  /** Claimed attempts skipped because a fresh worker heartbeat advertises them. */
  heartbeatProtected: number;
  /** Stalled attempts failed and re-queued. */
  retried: number;
  /** Stalled attempts failed with no retries left. */
  terminal: number;
  /** Published attempts the sweep acknowledged for a worker that never did. */
  publicationAcksRecovered: number;
  /** Sandboxes of stalled attempts the provider confirmed stopped. */
  sandboxesStopped: number;
  /** Steps skipped because a read, write or stop failed; each has a `sweep_incomplete` event. */
  incompleteSteps: number;
}

export interface StallSweepResult {
  stalledRunIds: string[];
  stalledJobIds: string[];
  stoppedSandboxIds: string[];
  retriedJobIds: string[];
  incomplete?: true;
  counts: StallSweepCounts;
  /** Every claimed attempt loaded, as `attemptKey(jobId, attemptCount)`. */
  claimedAttemptKeys: string[];
  /** Recovery events in the order they happened; see `reportStallSweep`. */
  events: RecoveryEvent[];
}
export interface StallSweepOptions {
  workspaceId?: string;
}

/**
 * Recover captured job attempts through the same ownership RPCs as the worker.
 * Publication is durable success; only a successful run bound to this exact
 * attempt may acknowledge it. A newer claim without a run ages from started_at,
 * even when the job retains terminal runs from older attempts.
 */
export async function sweepStalledRuns(
  admin: AdminClient,
  defaultStallTimeoutMs: number,
  options: StallSweepOptions = {},
): Promise<StallSweepResult> {
  const result: StallSweepResult = {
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
  };
  const incomplete = (reason: SweepIncompleteReason, job?: ClaimedJob, run?: RecoveryRun) => {
    result.incomplete = true;
    result.counts.incompleteSteps += 1;
    result.events.push({
      event: "sweep_incomplete",
      sweep: "stall",
      reason,
      ...(job ? attemptEntity(job) : {}),
      ...(!job && options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      ...(run ? { runId: run.id } : {}),
      ...(run?.sandbox_id ? { sandboxId: run.sandbox_id } : {}),
      ...(run?.sandbox_provider ? { provider: run.sandbox_provider } : {}),
    });
  };
  const jobs = await loadClaimedJobs(admin, options);
  if (!jobs) {
    incomplete("claimed_jobs_unreadable");
    return result;
  }
  result.counts.claimedAttempts = jobs.length;
  result.claimedAttemptKeys = jobs.map((job) => attemptKey(job.id, job.attempt_count));
  if (!jobs.length) return result;
  const now = Date.now();
  const freshWorkerJobIds = await loadFreshWorkerJobIds(admin, now);
  if (!freshWorkerJobIds) {
    incomplete("worker_heartbeats_unreadable");
    return result;
  }
  const candidates = jobs.filter((job) => !freshWorkerJobIds.has(job.id));
  result.counts.heartbeatProtected = jobs.length - candidates.length;
  if (!candidates.length) return result;

  const workspaceIds = [...new Set(candidates.map((job) => job.workspace_id))];
  const [runs, pinnedSettings, stallTimeouts, maxRetries] = await Promise.all([
    loadRuns(
      admin,
      candidates.map((job) => job.id),
      options.workspaceId,
    ),
    loadPinnedRecoverySettings(admin, candidates),
    loadStallTimeouts(admin, workspaceIds),
    loadMaxRetries(admin, workspaceIds),
  ]);
  if (!runs) {
    incomplete("attempt_runs_unreadable");
    return result;
  }
  // Every sweep, scoped or not, skips recovery when any settings read failed.
  // Default thresholds could retire an attempt a workspace allows to run
  // longer, or retry past its retry cap; the next sweep retries the read.
  if (!pinnedSettings || !stallTimeouts || !maxRetries) {
    incomplete("recovery_settings_unreadable");
    return result;
  }
  const runsByJob = new Map<string, RecoveryRun[]>();
  for (const run of runs) {
    if (!run.agent_job_id) continue;
    const jobRuns = runsByJob.get(run.agent_job_id) ?? [];
    jobRuns.push(run);
    runsByJob.set(run.agent_job_id, jobRuns);
  }
  const sandboxConnectionCache = new Map<string, SandboxConnection | null>();

  for (const job of candidates) {
    const jobRuns = runsByJob.get(job.id) ?? [];
    const ownedRun = jobRuns.find((run) => run.attempt_count === job.attempt_count);
    if (ownedRun?.status === "success") {
      // No live worker advertises this job, yet its attempt published: the
      // worker stopped between publication and acknowledgement.
      const { data: acknowledged, error } = await admin.rpc("complete_session_job_attempt", {
        p_job_id: job.id,
        p_attempt_count: job.attempt_count,
        p_run_id: ownedRun.id,
      });
      if (error) {
        incomplete("publication_ack_failed", job, ownedRun);
        console.error("[stall-detector] failed to acknowledge published attempt", {
          error: error.message,
          jobId: job.id,
          runId: ownedRun.id,
        });
      } else if (acknowledged === true) {
        result.counts.publicationAcksRecovered += 1;
        result.events.push({
          event: "publication_ack_recovered",
          ...attemptEntity(job),
          runId: ownedRun.id,
        });
      }
      continue;
    }
    // An owned terminal failure is already resolved transactionally. Legacy
    // terminal runs are history, not evidence about the latest queue claim.
    if (ownedRun && !isActiveRun(ownedRun)) continue;
    const pinned = pinnedSettings.get(job.id);
    const timeoutMs =
      pinned?.stallTimeoutMs ?? stallTimeouts.get(job.workspace_id) ?? defaultStallTimeoutMs;
    const activity = ownedRun
      ? (ownedRun.last_activity_at ?? ownedRun.created_at)
      : (job.started_at ?? job.created_at);
    const elapsed = now - Date.parse(activity);
    if (!Number.isFinite(elapsed)) {
      incomplete("invalid_activity_timestamp", job, ownedRun);
      continue;
    }
    if (elapsed < timeoutMs) continue;
    if (ownedRun) {
      const { data: publication, error: publicationError } = await admin
        .from("session_checkpoint_publications")
        .select("status, deadline_at")
        .eq("run_id", ownedRun.id)
        .eq("job_id", job.id)
        .eq("attempt_count", job.attempt_count)
        .eq("workspace_id", job.workspace_id)
        .maybeSingle();
      if (publicationError) {
        incomplete("publication_unreadable", job, ownedRun);
        continue;
      }
      if (
        publication &&
        ["pending", "claimed"].includes(publication.status) &&
        Date.parse(publication.deadline_at) > now
      )
        continue;
    }
    const reason = ownedRun
      ? `Stalled: no activity for ${Math.round(elapsed / 1000)}s (timeout: ${Math.round(timeoutMs / 1000)}s)`
      : RUNLESS_STALL_REASON;
    const { data: outcome, error } = await admin.rpc("fail_stalled_session_job_attempt", {
      p_job_id: job.id,
      p_attempt_count: job.attempt_count,
      p_run_id: ownedRun?.id,
      p_error: reason,
      p_retry: true,
      p_max_retries: pinned?.maxRetries ?? maxRetries.get(job.workspace_id) ?? DEFAULT_MAX_RETRIES,
    });
    if (error) {
      incomplete("stall_recovery_failed", job, ownedRun);
      console.error("[stall-detector] failed to recover captured attempt", {
        error: error.message,
        jobId: job.id,
        attemptCount: job.attempt_count,
      });
      continue;
    }
    // Publication may have won since our active-run snapshot. Its worker can
    // still be using the sandbox for PR delivery; success is not a cleanup receipt.
    if (outcome !== "queued" && outcome !== "error") continue;
    if (outcome === "queued") {
      result.retriedJobIds.push(job.id);
      result.counts.retried += 1;
    } else {
      result.stalledJobIds.push(job.id);
      result.counts.terminal += 1;
    }
    result.events.push({
      event: outcome === "queued" ? "stall_retry" : "stall_terminal",
      ...attemptEntity(job),
      ...(ownedRun ? { runId: ownedRun.id } : {}),
      reason,
    });

    // The RPC resolves ownership before any sandbox network operation. A retry
    // can start during stop(), but its distinct run/sandbox is never selected.
    const resolvedRuns = ownedRun
      ? [ownedRun]
      : jobRuns.filter((run) => run.attempt_count === null && isActiveRun(run));
    for (const run of resolvedRuns) {
      result.stalledRunIds.push(run.id);
      if (!(await insertRunErrorMessage(admin, run, reason)))
        incomplete("run_message_failed", job, run);
      if (!run.sandbox_id) continue;
      const mayStop = await mayStopRetiredRun(admin, run);
      if (mayStop === null) incomplete("cleanup_ownership_unreadable", job, run);
      if (!mayStop) continue;
      try {
        const stopped = options.workspaceId
          ? await stopRunSandbox(admin, run, sandboxConnectionCache, { throwOnError: true })
          : await stopRunSandbox(admin, run, sandboxConnectionCache);
        if (stopped) {
          result.stoppedSandboxIds.push(run.sandbox_id);
          result.counts.sandboxesStopped += 1;
        } else {
          // Skipped (no connection) or a best-effort stop the provider failed.
          // The reaper retries it once the run is past its grace window.
          incomplete("sandbox_not_stopped", job, run);
        }
      } catch (error) {
        // The attempt is already retired. Leave the sandbox to the reaper and
        // keep recovering the remaining attempts instead of aborting the sweep.
        incomplete("sandbox_not_stopped", job, run);
        // Best-effort stops redact provider failures themselves, so what throws
        // here is connection resolution. Strict workspace stops rethrow raw
        // provider errors, which may echo credentials; those are not logged.
        if (!options.workspaceId)
          console.error("[stall-detector] failed to stop stalled attempt sandbox", {
            error: redactedLogError(error),
            jobId: job.id,
            runId: run.id,
          });
      }
    }
  }
  return result;
}

async function mayStopRetiredRun(admin: AdminClient, run: RecoveryRun): Promise<boolean | null> {
  // fail_stalled_session_job_attempt locked this run and made it terminal. The sole
  // true-marker writer requires status=running, so it cannot acquire retention
  // after this read. Never authorize cleanup from the earlier sweep snapshot.
  const { data, error } = await admin
    .from("agent_runs")
    .select(
      "source_recovery_required, status, attempt_count, agent_job_id, sandbox_id, sandbox_provider, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id",
    )
    .eq("id", run.id)
    .eq("workspace_id", run.workspace_id)
    .maybeSingle();
  if (error) return null;
  return (
    data !== null &&
    data.status === "error" &&
    !data.source_recovery_required &&
    data.attempt_count === run.attempt_count &&
    data.agent_job_id === run.agent_job_id &&
    data.sandbox_id === run.sandbox_id &&
    data.sandbox_provider === run.sandbox_provider &&
    data.sandbox_connection_revision === run.sandbox_connection_revision &&
    data.sandbox_vercel_team_id === run.sandbox_vercel_team_id &&
    data.sandbox_vercel_project_id === run.sandbox_vercel_project_id
  );
}

function attemptEntity(job: ClaimedJob) {
  return {
    workspaceId: job.workspace_id,
    ...(job.session_id ? { sessionId: job.session_id } : {}),
    jobId: job.id,
    attemptCount: job.attempt_count,
  };
}

function isActiveRun(run: RecoveryRun) {
  return (ACTIVE_AGENT_RUN_STATUSES as readonly string[]).includes(run.status);
}

async function loadClaimedJobs(
  admin: AdminClient,
  options: StallSweepOptions,
): Promise<ClaimedJob[] | null> {
  const jobs: ClaimedJob[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = admin
      .from("agent_jobs")
      .select("id, attempt_count, session_id, workspace_id, started_at, created_at")
      .in("status", CLAIMED_AGENT_JOB_STATUSES);
    const scoped = options.workspaceId ? query.eq("workspace_id", options.workspaceId) : query;
    const { data, error } = await scoped
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) {
      console.error("[stall-detector] failed to load claimed jobs", { error: error.message });
      return null;
    }
    jobs.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return jobs;
  }
}

async function loadRuns(
  admin: AdminClient,
  jobIds: string[],
  workspaceId?: string,
): Promise<RecoveryRun[] | null> {
  const runs: RecoveryRun[] = [];
  for (let batch = 0; batch < jobIds.length; batch += PAGE_SIZE) {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const query = admin
        .from("agent_runs")
        .select(
          "id, source_recovery_required, workspace_id, agent_job_id, attempt_count, last_activity_at, created_at, status, sandbox_id, sandbox_provider, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id",
        )
        .in("agent_job_id", jobIds.slice(batch, batch + PAGE_SIZE));
      const scoped = workspaceId ? query.eq("workspace_id", workspaceId) : query;
      const { data, error } = await scoped
        .order("id", { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) {
        console.error("[stall-detector] failed to load attempt runs", { error: error.message });
        return null;
      }
      runs.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return runs;
}

async function loadPinnedRecoverySettings(admin: AdminClient, jobs: ClaimedJob[]) {
  const settings = new Map<string, { stallTimeoutMs: number; maxRetries: number }>();
  for (let batch = 0; batch < jobs.length; batch += PAGE_SIZE) {
    const { data, error } = await admin
      .from("pinned_job_recovery_settings")
      .select("job_id, stall_timeout_ms, max_retries")
      .in(
        "job_id",
        jobs.slice(batch, batch + PAGE_SIZE).map((job) => job.id),
      );
    if (error) {
      console.error("[stall-detector] failed to load pinned recovery settings", {
        error: error.message,
      });
      return null;
    }
    for (const {
      job_id: jobId,
      stall_timeout_ms: stallTimeoutMs,
      max_retries: maxRetries,
    } of data ?? []) {
      if (!jobId || stallTimeoutMs === null || maxRetries === null) return null;
      settings.set(jobId, { stallTimeoutMs, maxRetries });
    }
  }
  return settings;
}

async function insertRunErrorMessage(admin: AdminClient, run: RecoveryRun, reason: string) {
  const { error } = await admin.from("agent_run_messages").insert({
    agent_run_id: run.id,
    kind: "worker_error",
    message_md: `**Error:** ${reason}`,
    workspace_id: run.workspace_id,
  });
  if (error)
    console.error("[stall-detector] failed to record recovery message", {
      error: error.message,
      runId: run.id,
    });
  return !error;
}

async function loadFreshWorkerJobIds(
  admin: AdminClient,
  nowMs: number,
): Promise<Set<string> | null> {
  const { data, error } = await admin
    .from("worker_heartbeats")
    .select("active_job_ids")
    .gte("last_heartbeat_at", new Date(nowMs - FRESH_WORKER_HEARTBEAT_MS).toISOString());
  if (error) {
    console.error("[stall-detector] failed to load worker heartbeats", { error: error.message });
    return null;
  }
  return new Set((data ?? []).flatMap((row) => row.active_job_ids ?? []));
}

/**
 * Load stall_timeout_ms from workspace_agent_config for a set of workspaces.
 */
async function loadStallTimeouts(
  admin: AdminClient,
  workspaceIds: string[],
): Promise<Map<string, number> | null> {
  const result = new Map<string, number>();

  if (workspaceIds.length === 0) return result;

  const { data, error } = await admin
    .from("workspace_agent_config")
    .select("workspace_id, value_json")
    .in("workspace_id", workspaceIds)
    .eq("key", "stall_timeout_ms");

  if (error) {
    console.error("[stall-detector] failed to load stall timeouts", { error: error.message });
    return null;
  }

  for (const row of data ?? []) {
    const value = row.value_json;
    if (typeof value === "number" && Number.isInteger(value) && value > 0) {
      result.set(row.workspace_id, value);
    }
  }

  return result;
}

/**
 * Load max_retries per workspace; missing entries fall back to the default.
 */
async function loadMaxRetries(
  admin: AdminClient,
  workspaceIds: string[],
): Promise<Map<string, number> | null> {
  const result = new Map<string, number>();

  if (workspaceIds.length === 0) return result;

  const { data, error } = await admin
    .from("workspace_agent_config")
    .select("workspace_id, value_json")
    .in("workspace_id", workspaceIds)
    .eq("key", "max_retries");

  if (error) {
    console.error("[stall-detector] failed to load max retries", { error: error.message });
    return null;
  }

  for (const row of data ?? []) {
    const value = row.value_json;
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
      result.set(row.workspace_id, value);
    }
  }

  return result;
}
