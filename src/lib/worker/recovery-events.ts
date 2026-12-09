/**
 * Recovery events make the worker's self-healing visible. Each event is one
 * JSON log line, so a run of quiet retries (for example every run stalling
 * because activity stopped being recorded) shows up as a pattern instead of a
 * scattered "Stalled:" message per run.
 *
 * The line shape is a versioned contract that a later alerting hook can match
 * on; see "Recovery events" in `docs/deployment/worker-operations.md`. Add
 * fields freely, but bump `RECOVERY_EVENT_VERSION` before renaming or removing one.
 */

export const RECOVERY_EVENT_VERSION = 1;
/** The `kind` of every recovery line, so log queries can select them exactly. */
export const RECOVERY_EVENT_KIND = "wallie.recovery";
/** `stall_rate_high` fires when stalled attempts exceed this share of attempts. */
export const STALL_RATE_THRESHOLD = 0.05;
/** The Node worker measures the stall rate over this rolling window. */
export const DEFAULT_STALL_RATE_WINDOW_MS = 60 * 60_000;

/**
 * Which scheduler ran the sweep that produced an event. `cloudflare-dispatch`
 * is the Cloudflare dispatcher and its attempt Workflows recovering an
 * interrupted attempt.
 */
export type RecoveryOrigin =
  | "node-worker"
  | "cloudflare-maintenance"
  | "cloudflare-dispatch"
  | "workspace-maintenance";
export type RecoveryEventLevel = "warn" | "error";

/** Why a stall sweep or reaper pass could not finish all of its work. */
export type SweepIncompleteReason =
  | "claimed_jobs_unreadable"
  | "worker_heartbeats_unreadable"
  | "attempt_runs_unreadable"
  | "recovery_settings_unreadable"
  | "publication_ack_failed"
  | "invalid_activity_timestamp"
  | "publication_unreadable"
  | "stall_recovery_failed"
  | "run_message_failed"
  | "cleanup_ownership_unreadable"
  | "sandbox_not_stopped"
  | "sandbox_ownership_unreadable";

interface AttemptEntity {
  workspaceId: string;
  sessionId?: string;
  jobId: string;
  attemptCount: number;
  runId?: string;
}

interface SandboxEntity {
  workspaceId: string;
  provider: string;
  sandboxId: string;
  /** Milliseconds since the provider created the sandbox. */
  ageMs: number;
  sessionId?: string;
  jobId?: string;
  runId?: string;
}

export type RecoveryEvent =
  /** A stalled attempt was failed and its job re-queued for another attempt. */
  | (AttemptEntity & { event: "stall_retry"; reason: string })
  /** A stalled attempt was failed and its job ran out of retries. */
  | (AttemptEntity & { event: "stall_terminal"; reason: string })
  /** A published attempt was never acknowledged; the sweep acknowledged it. */
  | (AttemptEntity & { event: "publication_ack_recovered"; runId: string })
  /**
   * Maintenance adopted a saved checkpoint publication that its own attempt
   * did not finish: the worker died, or its in-attempt publication failed.
   */
  | (AttemptEntity & {
      event: "publication_adoption_recovered";
      sessionId: string;
      runId: string;
      /** Publication tries so far, including the one that adopted it. */
      publicationAttemptCount: number;
    })
  /** Stalled attempts exceeded `STALL_RATE_THRESHOLD` of recent attempts. */
  | {
      event: "stall_rate_high";
      stalled: number;
      attempts: number;
      rate: number;
      threshold: number;
      /** Rolling window length, or null when only this sweep was measured. */
      windowMs: number | null;
    }
  /** A sweep skipped part of its work; the next sweep retries it. */
  | {
      event: "sweep_incomplete";
      sweep: "stall" | "reaper";
      reason: SweepIncompleteReason;
      workspaceId?: string;
      sessionId?: string;
      jobId?: string;
      attemptCount?: number;
      runId?: string;
      provider?: string;
      sandboxId?: string;
    }
  /** The reaper stopped a sandbox whose owning run had already finished. */
  | (SandboxEntity & { event: "orphan_reaped" })
  /** The provider refused or failed to stop an orphan; it keeps running. */
  | (SandboxEntity & { event: "orphan_stop_failed"; error: string })
  /** The provider could not list a connection's sandboxes (for example a revoked key). */
  | { event: "sandbox_list_failed"; workspaceId: string; provider: string; error: string };

export type RecoveryEventName = RecoveryEvent["event"];

export const RECOVERY_EVENT_LEVELS = {
  stall_retry: "warn",
  stall_terminal: "error",
  publication_ack_recovered: "error",
  publication_adoption_recovered: "warn",
  stall_rate_high: "error",
  sweep_incomplete: "warn",
  orphan_reaped: "warn",
  orphan_stop_failed: "error",
  sandbox_list_failed: "error",
} as const satisfies Record<RecoveryEventName, RecoveryEventLevel>;

export interface RecoveryReportOptions {
  origin: RecoveryOrigin;
  /** Clock for the `at` field and the rolling window; defaults to `Date.now()`. */
  now?: number;
}

/** The exact object serialized for one event. */
export function recoveryEventLine(event: RecoveryEvent, options: RecoveryReportOptions) {
  return {
    kind: RECOVERY_EVENT_KIND,
    version: RECOVERY_EVENT_VERSION,
    level: RECOVERY_EVENT_LEVELS[event.event],
    origin: options.origin,
    at: new Date(options.now ?? Date.now()).toISOString(),
    ...event,
  };
}

/** Write one JSON line per event: errors to `console.error`, the rest to `console.warn`. */
export function emitRecoveryEvents(
  events: readonly RecoveryEvent[],
  options: RecoveryReportOptions,
): void {
  for (const event of events) {
    const line = recoveryEventLine(event, options);
    const text = JSON.stringify(line);
    if (line.level === "error") console.error(text);
    else console.warn(text);
  }
}

/** `${jobId}:${attemptCount}`, the identity of one claimed attempt. */
export function attemptKey(jobId: string, attemptCount: number) {
  return `${jobId}:${attemptCount}`;
}

export interface StallRateObservation {
  /** Distinct claimed attempts in the measured window (or this sweep). */
  attempts: number;
  /** Distinct attempts among them that a sweep failed as stalled. */
  stalled: number;
  windowMs: number | null;
}

/**
 * Distinct claimed attempts and stalls over a rolling window, for a long-lived
 * process. An attempt that finished between two sweeps is never seen, so the
 * denominator undercounts short attempts and the rate errs high.
 */
export interface StallRateWindow {
  observe(input: {
    claimedAttemptKeys: readonly string[];
    stalledAttemptKeys: readonly string[];
    now: number;
  }): StallRateObservation;
}

export function createStallRateWindow(windowMs = DEFAULT_STALL_RATE_WINDOW_MS): StallRateWindow {
  const claimed = new Map<string, number>();
  const stalled = new Map<string, number>();
  const prune = (entries: Map<string, number>, cutoff: number) => {
    for (const [key, seenAt] of entries) if (seenAt < cutoff) entries.delete(key);
  };
  return {
    observe({ claimedAttemptKeys, stalledAttemptKeys, now }) {
      for (const key of claimedAttemptKeys) claimed.set(key, now);
      for (const key of stalledAttemptKeys) {
        claimed.set(key, now);
        stalled.set(key, now);
      }
      prune(claimed, now - windowMs);
      prune(stalled, now - windowMs);
      return { attempts: claimed.size, stalled: stalled.size, windowMs };
    },
  };
}

/** What `reportStallSweep` needs from a `sweepStalledRuns` result. */
export interface StallSweepReport {
  events: readonly RecoveryEvent[];
  /** Every claimed attempt the sweep loaded, as `attemptKey(jobId, attemptCount)`. */
  claimedAttemptKeys: readonly string[];
}

/**
 * Emit a stall sweep's events, then an error-level `stall_rate_high` line when
 * this sweep stalled an attempt and stalls exceed `STALL_RATE_THRESHOLD` of
 * recent attempts. With a `rateWindow` the rate covers distinct attempts seen
 * across sweeps; without one it covers only the attempts this sweep loaded.
 */
export function reportStallSweep(
  sweep: StallSweepReport,
  options: RecoveryReportOptions & { rateWindow?: StallRateWindow },
): StallRateObservation {
  const now = options.now ?? Date.now();
  emitRecoveryEvents(sweep.events, { ...options, now });
  const stalledAttemptKeys = sweep.events.flatMap((event) =>
    event.event === "stall_retry" || event.event === "stall_terminal"
      ? [attemptKey(event.jobId, event.attemptCount)]
      : [],
  );
  const observation = options.rateWindow
    ? options.rateWindow.observe({
        claimedAttemptKeys: sweep.claimedAttemptKeys,
        stalledAttemptKeys,
        now,
      })
    : {
        attempts: new Set([...sweep.claimedAttemptKeys, ...stalledAttemptKeys]).size,
        stalled: new Set(stalledAttemptKeys).size,
        windowMs: null,
      };
  const rate = observation.attempts > 0 ? observation.stalled / observation.attempts : 0;
  if (stalledAttemptKeys.length > 0 && rate > STALL_RATE_THRESHOLD) {
    emitRecoveryEvents(
      [
        {
          event: "stall_rate_high",
          stalled: observation.stalled,
          attempts: observation.attempts,
          rate: Math.round(rate * 10_000) / 10_000,
          threshold: STALL_RATE_THRESHOLD,
          windowMs: observation.windowMs,
        },
      ],
      { ...options, now },
    );
  }
  return observation;
}
