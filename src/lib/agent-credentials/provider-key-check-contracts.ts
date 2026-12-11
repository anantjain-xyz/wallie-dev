/**
 * Shared contract for the live check Wallie runs against a provider when a
 * personal API key is saved or re-tested. Safe for client bundles: it carries
 * no key material and no network code (see `provider-key-check.ts`).
 */

/** A pasted personal credential, named by where it is stored and how it is used. */
export type ProviderKeyTarget =
  | { kind: "anthropic_api_key" }
  | { kind: "openai_api_key" }
  | { kind: "codex_access_token" }
  | { kind: "opencode_zen_api_key" }
  | { kind: "opencode_provider_api_key"; providerId: string };

/** Provider APIs Wallie can authenticate a key against, each at one fixed official host. */
export type ProviderKeyService =
  | "anthropic"
  | "deepseek"
  | "groq"
  | "mistral"
  | "openai"
  | "openrouter";

export const PROVIDER_KEY_SERVICE_LABELS = {
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
  groq: "Groq",
  mistral: "Mistral",
  openai: "OpenAI",
  openrouter: "OpenRouter",
} as const satisfies Record<ProviderKeyService, string>;

/**
 * OpenCode/Pi provider ids whose keys go to a single official host Wallie knows.
 * Any other id (including custom providers) is saved without a live check.
 */
const OPENCODE_PROVIDER_SERVICES: Readonly<Record<string, ProviderKeyService>> = {
  anthropic: "anthropic",
  deepseek: "deepseek",
  groq: "groq",
  mistral: "mistral",
  openai: "openai",
  openrouter: "openrouter",
};

/** The provider API a target can be checked against, or null when Wallie has no safe check. */
export function providerKeyServiceFor(target: ProviderKeyTarget): ProviderKeyService | null {
  switch (target.kind) {
    case "anthropic_api_key":
      return "anthropic";
    case "openai_api_key":
      return "openai";
    case "codex_access_token":
    case "opencode_zen_api_key":
      return null;
    case "opencode_provider_api_key":
      return Object.hasOwn(OPENCODE_PROVIDER_SERVICES, target.providerId)
        ? OPENCODE_PROVIDER_SERVICES[target.providerId]
        : null;
  }
}

export type ProviderKeyUnverifiableReason =
  /** Wallie has no safe, side-effect-free check for this credential type or provider id. */
  | "not_supported"
  /** The provider did not answer before the deadline. */
  | "timeout"
  /** The request never reached the provider (DNS, TLS, connection, redirect). */
  | "unreachable"
  /**
   * The provider refused the check without saying the key is invalid (403, or a
   * 401 that also covers restricted keys). The key may still work for runs.
   */
  | "access_denied"
  /** The provider throttled the check. */
  | "rate_limited"
  /** The provider answered with a server error. */
  | "provider_error"
  /** The provider answered with a status Wallie does not treat as a verdict on the key. */
  | "unexpected_response";

/**
 * Outcome of one check. `rejected` means the provider said the key itself is
 * invalid (see the per-service 401 policy in `provider-key-check.ts`);
 * `unverifiable` means Wallie could not get a verdict and must not block the save.
 * Messages are Wallie's own wording; provider responses are never passed through.
 */
export type ProviderKeyCheckResult =
  | { status: "verified"; service: ProviderKeyService; message: string }
  | { status: "rejected"; service: ProviderKeyService; message: string }
  | {
      status: "unverifiable";
      reason: ProviderKeyUnverifiableReason;
      /** True when trying again later could produce a verdict. */
      retryable: boolean;
      service: ProviderKeyService | null;
      message: string;
    };

/** The verification part of a save or re-test response, as the client receives it. */
export type ProviderKeyVerification = {
  checkedAt: string;
  message: string;
  retryable: boolean;
  status: ProviderKeyCheckResult["status"];
};

export function toProviderKeyVerification(
  result: ProviderKeyCheckResult,
  checkedAt = new Date().toISOString(),
): ProviderKeyVerification {
  return {
    checkedAt,
    message: result.message,
    retryable: result.status === "unverifiable" && result.retryable,
    status: result.status,
  };
}

/** Narrow an unknown response field to a verification, or null when it is absent or malformed. */
export function readProviderKeyVerification(value: unknown): ProviderKeyVerification | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    (record.status !== "verified" &&
      record.status !== "rejected" &&
      record.status !== "unverifiable") ||
    typeof record.message !== "string" ||
    typeof record.checkedAt !== "string"
  ) {
    return null;
  }
  return {
    checkedAt: record.checkedAt,
    message: record.message,
    retryable: record.retryable === true,
    status: record.status,
  };
}
