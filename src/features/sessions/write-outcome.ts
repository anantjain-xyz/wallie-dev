export class SessionWriteResponseError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super("Session action did not return a receipt.");
  }
}

export function isUnconfirmedSessionWrite(error: unknown) {
  return (
    !(error instanceof SessionWriteResponseError) ||
    error.code === "reconciliation_required" ||
    error.status < 400 ||
    error.status === 408 ||
    error.status >= 500
  );
}

export function sessionWriteRejection(error: unknown) {
  if (!(error instanceof SessionWriteResponseError)) return undefined;
  if (error.status === 401) return "Sign in again before trying again.";
  if (error.status === 403) return "You don’t have permission to take this action.";
  if (error.status === 404) return "This session is no longer available.";
  if (error.status === 429) return "Too many requests. Wait a moment, then try again.";
  return undefined;
}
