/** A check stops itself this long after it starts and records an error. */
export const SANDBOX_CAPABILITY_CHECK_LIMIT_MS = 14 * 60 * 1000;

/**
 * A `running` check older than this belongs to a process that died. The extra
 * minute lets a check at its limit save its result. The same 15 minutes is in
 * `begin_sandbox_connection_mutation` and `set_active_sandbox_provider`.
 */
export const STALE_SANDBOX_CAPABILITY_CHECK_MS = SANDBOX_CAPABILITY_CHECK_LIMIT_MS + 60 * 1000;
