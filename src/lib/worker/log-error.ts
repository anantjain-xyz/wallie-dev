import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";

const MAX_LOGGED_ERROR_LENGTH = 500;

/**
 * A bounded, credential-redacted summary of a caught error for operational logs.
 * Transport errors can carry authorization headers or tokenized URLs, so the
 * raw error object, its stack and its response body are never logged.
 */
export function redactedLogError(error: unknown): string {
  const summary =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === "string"
        ? error
        : "Non-error value thrown";
  const redacted = redactRunSensitiveText(summary.trim() || "Unknown error");
  return redacted.length > MAX_LOGGED_ERROR_LENGTH
    ? `${redacted.slice(0, MAX_LOGGED_ERROR_LENGTH - 3)}...`
    : redacted;
}
