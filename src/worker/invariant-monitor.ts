import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;

/** How often the Node worker records runtime invariant violations. */
export const RUNTIME_INVARIANT_MONITOR_INTERVAL_MS = 5 * 60_000;

/**
 * The Cloudflare maintenance workflow runs once per one-minute tick, so it
 * monitors on every fifth tick to match the Node cadence.
 */
export const RUNTIME_INVARIANT_MONITOR_TICKS = 5;

/** Bounds one pass, well inside the Cloudflare maintenance step timeout. */
const RUNTIME_INVARIANT_MONITOR_TIMEOUT_MS = 60_000;

/** A first pass over legacy rows can report many; log a bounded number per pass. */
const MAX_LOGGED_VIOLATIONS = 100;

interface RuntimeInvariantViolation {
  check_name: string;
  entity_id: string;
  detail: unknown;
  first_seen_at: string;
}

interface RuntimeInvariantMonitorResult {
  newViolations: number;
}

// The generated database types do not yet declare this RPC (they are
// regenerated from a local stack), so the call is typed here and its rows are
// checked at runtime before they are logged.
type RecordRuntimeInvariantViolations = (fn: "record_runtime_invariant_violations") => {
  abortSignal(
    signal: AbortSignal,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

function isViolation(row: unknown): row is RuntimeInvariantViolation {
  if (typeof row !== "object" || row === null) return false;
  const candidate = row as Record<string, unknown>;
  return (
    typeof candidate.check_name === "string" &&
    typeof candidate.entity_id === "string" &&
    typeof candidate.first_seen_at === "string"
  );
}

/**
 * Record the current runtime invariant violations (see
 * internal.runtime_invariant_violations) and log each one seen for the first
 * time as one structured JSON line. Violations stay open in
 * internal.invariant_violations until they vanish, so each is logged once.
 * Throws when the RPC fails, so the maintenance runner logs it and retries on
 * its next pass.
 */
export async function monitorRuntimeInvariants(
  admin: AdminClient,
): Promise<RuntimeInvariantMonitorResult> {
  const client = admin as unknown as { rpc: RecordRuntimeInvariantViolations };
  const { data, error } = await client
    .rpc("record_runtime_invariant_violations")
    .abortSignal(AbortSignal.timeout(RUNTIME_INVARIANT_MONITOR_TIMEOUT_MS));
  if (error) {
    throw new Error(`Runtime invariant monitor failed: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(data) || !data.every(isViolation)) {
    throw new Error("Runtime invariant monitor returned malformed rows.");
  }
  for (const violation of data.slice(0, MAX_LOGGED_VIOLATIONS)) {
    console.error(
      JSON.stringify({
        event: "invariant_violation",
        check: violation.check_name,
        entityId: violation.entity_id,
        firstSeenAt: violation.first_seen_at,
        detail: violation.detail,
      }),
    );
  }
  if (data.length > MAX_LOGGED_VIOLATIONS) {
    console.error(
      JSON.stringify({
        event: "invariant_violation_overflow",
        logged: MAX_LOGGED_VIOLATIONS,
        unlogged: data.length - MAX_LOGGED_VIOLATIONS,
      }),
    );
  }
  return { newViolations: data.length };
}
