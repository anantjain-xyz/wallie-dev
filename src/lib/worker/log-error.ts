import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";

const MAX_LOGGED_ERROR_LENGTH = 500;
const MAX_CAUSE_DEPTH = 3;

function describe(error: unknown): string | undefined {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "string") return error;
  // Supabase/PostgREST errors may arrive as plain { message, code } objects.
  if (error && typeof error === "object" && "message" in error) {
    const { message } = error;
    if (typeof message === "string") return message;
  }
  return undefined;
}

/**
 * A bounded, credential-redacted summary of a caught error for operational logs.
 * Transport errors can carry authorization headers or tokenized URLs, so the
 * raw error object, its stack and its response body are never logged. Up to
 * three `cause` messages are appended so a fixed wrapper message keeps its
 * underlying reason.
 */
export function redactedLogError(error: unknown): string {
  const parts = [describe(error) ?? "Non-error value thrown"];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && cause !== undefined; depth++) {
    const described = describe(cause);
    if (described === undefined) break;
    parts.push(described);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  const redacted = redactRunSensitiveText(parts.join(" <- caused by: ").trim() || "Unknown error");
  return redacted.length > MAX_LOGGED_ERROR_LENGTH
    ? `${redacted.slice(0, MAX_LOGGED_ERROR_LENGTH - 3)}...`
    : redacted;
}
