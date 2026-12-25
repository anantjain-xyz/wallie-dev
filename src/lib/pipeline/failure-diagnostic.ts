import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";

export const RUN_FAILURE_DIAGNOSTIC_MAX_LENGTH = 1000;
export const VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH = 4_096;

/**
 * PostgREST refuses text with half of a surrogate pair, as a cut can leave, and
 * Postgres refuses a NUL. An agent's error can hold either.
 */
export function storableText(text: string): string {
  return text.replace(/[\u0000\uD800-\uDFFF]/gu, "\uFFFD");
}

export function sanitizeRunFailureDiagnostic(
  message: string,
  maxLength = RUN_FAILURE_DIAGNOSTIC_MAX_LENGTH,
): string {
  const fallback = "Stage generation failed";
  const sanitized = redactRunSensitiveText(message.trim() || fallback);

  if (sanitized.length > maxLength) {
    return `${storableText(sanitized.slice(0, maxLength - 3))}...`;
  }

  return storableText(sanitized);
}
