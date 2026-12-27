const transientCodes = new Set([
  "40001",
  "40P01",
  "55P03",
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST003",
]);

/** A transaction, connection or resource failure that an identical later request can survive. */
export function isTransientDatabaseCode(code: string) {
  return transientCodes.has(code) || /^(08|53|57)/.test(code);
}

/**
 * Whether a PostgREST error is transient. Postgres and PostgREST name every
 * refusal, so an error without a code came from the network or a gateway:
 * postgrest-js reports a failed fetch with an empty code.
 */
export function isTransientDatabaseError(error: { code?: string }) {
  return !error.code || isTransientDatabaseCode(error.code);
}
