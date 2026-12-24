import { STALE_SANDBOX_CAPABILITY_CHECK_MS } from "./constants";

const INTERRUPTED_CHECK_ERROR =
  "The sandbox check was interrupted before it finished. Run it again.";

/**
 * Read a check row's outcome. Only the process that runs a check completes it,
 * so a `running` row outlives a killed process; past the stale window it counts
 * as failed. The row itself is unchanged, so a late completion still applies.
 */
export function readSandboxCapabilityCheckOutcome(row: {
  checked_at?: unknown;
  error_text?: unknown;
  status?: unknown;
}): { errorText: string | null; status: "error" | "running" | "success" } {
  const errorText = typeof row.error_text === "string" ? row.error_text : null;
  if (row.status === "success") return { errorText, status: "success" };
  if (row.status !== "running") return { errorText, status: "error" };
  const startedAt = typeof row.checked_at === "string" ? Date.parse(row.checked_at) : NaN;
  return Date.now() - startedAt > STALE_SANDBOX_CAPABILITY_CHECK_MS
    ? { errorText: errorText ?? INTERRUPTED_CHECK_ERROR, status: "error" }
    : { errorText, status: "running" };
}
