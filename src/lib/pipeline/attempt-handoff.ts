import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";
import { ExecutionOwnershipLostError } from "./run-events";
import { WorkerAttemptDeadlineError } from "./worker-attempt-deadline";

const VALIDATION_RESERVE_MS = 10 * 60_000;
const FINALIZATION_RESERVE_MS = 2 * 60_000;
export const VALIDATION_IO_MS = 15_000;
/**
 * Bounded harness work that must still follow a validation command inside the
 * validation window: its identity probe, the final probe and one timing write.
 */
export const VALIDATION_COMMAND_TAIL_MS = 2 * VALIDATION_IO_MS + 2_000;

const failureMessages = {
  attempt_timeout: "Wallie attempt exceeded its deadline.",
  agent_timeout: "Agent exceeded its handoff deadline; time was reserved for Wallie.",
  insufficient_runway:
    "Validation ran out of time: a check in the frozen plan could not finish before the finalization reserve.",
  validation_timeout: "Wallie validation exceeded its deadline.",
  finalization_timeout: "Wallie finalization exceeded the attempt deadline.",
  validation_incomplete: "Wallie could not complete validation on the exact checkpoint.",
  validation_failed: "A required validation check or report did not pass.",
  validation_unavailable: "A required validation check is unavailable on this worker.",
  timing_unavailable: "Wallie could not record timing for the owned attempt.",
};

export type ValidationIncompleteStage =
  | "plan"
  | "admit"
  | "commands"
  | "browser"
  | "final_checkpoint"
  | "persist"
  | "handoff";

/**
 * Secret-free description of why validation could not complete on the exact
 * checkpoint: fixed stage/failure tokens, allowlisted schema field paths, Zod
 * issue codes, SQLSTATE/PostgREST codes, or error class names. Never raw text.
 */
export type ValidationIncompleteDiagnostic = {
  stage: ValidationIncompleteStage;
  failure: string;
  path?: string;
  issue?: string;
  errorCode?: string;
  errorName?: string;
};

const SAFE_DIAGNOSTIC_TOKEN = /^[a-z][a-z0-9_]{0,63}$/;
const SAFE_DIAGNOSTIC_PATH =
  /^(?:[a-zA-Z][a-zA-Z0-9_]{0,31}|\d{1,3})(?:\.(?:[a-zA-Z][a-zA-Z0-9_]{0,31}|\d{1,3})){0,11}$/;
const SAFE_DATABASE_ERROR_CODE = /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/;
const SAFE_ERROR_CLASS_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export function safeDiagnosticErrorName(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  return SAFE_ERROR_CLASS_NAME.test(error.name) ? error.name : undefined;
}

export function safeDatabaseErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === "string" && SAFE_DATABASE_ERROR_CODE.test(code) ? code : undefined;
}

function formatValidationDiagnostic(diagnostic: ValidationIncompleteDiagnostic): string {
  const fields = [`stage=${diagnostic.stage}`];
  if (SAFE_DIAGNOSTIC_TOKEN.test(diagnostic.failure)) fields.push(`failure=${diagnostic.failure}`);
  if (diagnostic.path && SAFE_DIAGNOSTIC_PATH.test(diagnostic.path))
    fields.push(`path=${diagnostic.path}`);
  if (diagnostic.issue && SAFE_DIAGNOSTIC_TOKEN.test(diagnostic.issue))
    fields.push(`issue=${diagnostic.issue}`);
  if (diagnostic.errorCode && SAFE_DATABASE_ERROR_CODE.test(diagnostic.errorCode))
    fields.push(`code=${diagnostic.errorCode}`);
  if (diagnostic.errorName && SAFE_ERROR_CLASS_NAME.test(diagnostic.errorName))
    fields.push(`error=${diagnostic.errorName}`);
  return ` Diagnostic: ${fields.join(" ")}.`;
}

/** Plain error carrying a secret-free validation diagnostic without changing non-handoff semantics. */
export class ValidationDiagnosticError extends Error {
  constructor(
    message: string,
    readonly diagnostic: ValidationIncompleteDiagnostic,
  ) {
    super(message);
    this.name = "ValidationDiagnosticError";
  }
}

export class AttemptHandoffError extends Error {
  constructor(
    readonly code: keyof typeof failureMessages,
    readonly diagnostic?: ValidationIncompleteDiagnostic,
  ) {
    super(failureMessages[code] + (diagnostic ? formatValidationDiagnostic(diagnostic) : ""));
    this.name = "AttemptHandoffError";
  }
}

export function reserveAttemptHandoff(deadlineMs: number, validates: boolean, now = Date.now()) {
  const remaining = Math.max(0, deadlineMs - now);
  const finalizationMs = Math.min(FINALIZATION_RESERVE_MS, Math.floor(remaining / 6_000) * 1000);
  const reserveMs = validates
    ? Math.min(VALIDATION_RESERVE_MS, Math.floor(remaining / 3_000) * 1000)
    : finalizationMs;
  return {
    agentDeadlineMs: deadlineMs - reserveMs,
    validationDeadlineMs: deadlineMs - finalizationMs,
  };
}

/** Time a validation command may still run when it starts at `now`. */
export function validationCommandRunwayMs(validationDeadlineMs: number, now = Date.now()) {
  return validationDeadlineMs - VALIDATION_COMMAND_TAIL_MS - now;
}

export function handoffSignal(deadlineMs: number, parent: AbortSignal | undefined, error: Error) {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const abort = () => controller.abort(error);
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) abort();
  const timer = remaining > 0 ? setTimeout(abort, remaining) : undefined;
  return {
    signal,
    check() {
      if (Date.now() >= deadlineMs) abort();
      signal.throwIfAborted();
    },
    [Symbol.dispose]: () => clearTimeout(timer),
  };
}

export async function untilAbort<T>(work: () => PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work();
  signal.throwIfAborted();
  let rejectAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(signal.reason);
    signal.addEventListener("abort", rejectAbort, { once: true });
  });
  try {
    const result = await Promise.race([
      aborted,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return work();
      }),
    ]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", rejectAbort);
  }
}

/** How an iterator abandoned at abort finished: its interrupted read, then its `return()`. */
export type AbandonedAgentStop = {
  read: PromiseSettledResult<unknown>;
  closed: PromiseSettledResult<unknown>;
};

/**
 * `onAbandoned` receives how an iterator abandoned at abort finished closing.
 * A fulfilled `closed` is the runner's own acknowledgment that it stopped. A
 * rejected one means it could not confirm that, and a runner cut off mid-read
 * reports a failed cleanup through `read` instead.
 */
export async function* observeAgent<T>(
  stream: AsyncIterable<T>,
  signal: AbortSignal,
  onAbandoned?: (stop: Promise<AbandonedAgentStop>) => void,
) {
  const iterator = stream[Symbol.asyncIterator]();
  let drained = false;
  let reading: Promise<IteratorResult<T>> | undefined;
  try {
    for (;;) {
      const item = await untilAbort(() => (reading = iterator.next()), signal);
      if (item.done) {
        drained = true;
        return;
      }
      yield item.value;
    }
  } finally {
    if (!drained && iterator.return) {
      if (signal.aborted) {
        // Settling both keeps a failed close from becoming an unhandled rejection.
        const stop = Promise.allSettled([reading, iterator.return()]).then(([read, closed]) => ({
          read,
          closed,
        }));
        onAbandoned?.(stop);
      } else await untilAbort(() => iterator.return!(), signal);
    }
  }
}

export type AttemptPhase = "agent" | "validation" | "finalization" | "command" | "browser";
export type PhaseOutcome =
  | "completed"
  | "failed"
  | "timeout"
  | "interrupted"
  | "insufficient_runway"
  | "unavailable";

export function handoffOutcome(error: unknown, interrupted = false): PhaseOutcome {
  if (error instanceof WorkerAttemptDeadlineError) return "timeout";
  if (!(error instanceof AttemptHandoffError)) return interrupted ? "interrupted" : "failed";
  if (
    error.code === "attempt_timeout" ||
    error.code === "agent_timeout" ||
    error.code === "validation_timeout" ||
    error.code === "finalization_timeout"
  )
    return "timeout";
  if (error.code === "insufficient_runway") return error.code;
  if (error.code === "validation_unavailable") return "unavailable";
  return "failed";
}

export function createAttemptTimings(
  admin: SupabaseClient<Database>,
  identity: { jobId: string; runId: string; attemptCount: number },
) {
  return async (
    phase: AttemptPhase,
    ordinal: number,
    entry: { budgetMs: number } | { outcome: PhaseOutcome },
    parent?: AbortSignal,
  ) => {
    using deadline = handoffSignal(
      Date.now() + 2_000,
      parent,
      new AttemptHandoffError("timing_unavailable"),
    );
    const { data, error } = await untilAbort(
      () =>
        admin
          .rpc("record_session_attempt_timing", {
            p_job_id: identity.jobId,
            p_run_id: identity.runId,
            p_attempt_count: identity.attemptCount,
            p_phase: phase,
            p_ordinal: ordinal,
            ...("budgetMs" in entry
              ? { p_budget_ms: entry.budgetMs }
              : { p_outcome: entry.outcome }),
          })
          .abortSignal(deadline.signal),
      deadline.signal,
    );
    deadline.check();
    if (error) throw new AttemptHandoffError("timing_unavailable");
    if (!data) throw new ExecutionOwnershipLostError();
  };
}

export type AttemptTimings = ReturnType<typeof createAttemptTimings>;
