import "server-only";

import {
  PROVIDER_KEY_SERVICE_LABELS,
  providerKeyServiceFor,
  type ProviderKeyCheckResult,
  type ProviderKeyService,
  type ProviderKeyTarget,
  type ProviderKeyUnverifiableReason,
} from "@/lib/agent-credentials/provider-key-check-contracts";

/**
 * Live authentication check for a pasted personal provider key.
 *
 * Each service has one fixed, official endpoint that lists models or describes
 * the key: an authenticated, read-only request with no usage cost. The key is
 * sent only there, never to a user-supplied URL, and redirects are not
 * followed, so the key cannot be carried to another host. Nothing here logs, and nothing
 * from the provider's response (body, headers, error text) leaves this module:
 * the status code is read and, for an OpenAI-style 401, at most a few KB of the
 * body to pick out `error.code`, which is compared and then discarded. The
 * result carries Wallie's own wording.
 *
 * A key is reported `rejected` (and the save refused) only when the provider
 * says the key itself is invalid. A 403, or a 401 that can also mean "valid key
 * without permission for this endpoint", is `unverifiable` and the key is saved.
 */

export const PROVIDER_KEY_CHECK_TIMEOUT_MS = 5_000;

/**
 * How a 401 from the check endpoint is read:
 * - `invalid_key`: the provider documents 401 only for a missing, wrong or
 *   revoked key (missing permission is a 403 or cannot happen on this endpoint).
 * - `error_code`: 401 also covers restricted keys lacking the endpoint's
 *   permission; only `error.code === "invalid_api_key"` means the key is invalid.
 * - `ambiguous`: no documented way to tell them apart, so never block the save.
 */
type UnauthorizedPolicy = "ambiguous" | "error_code" | "invalid_key";

type ServiceCheck = {
  headers: (key: string) => Record<string, string>;
  unauthorized: UnauthorizedPolicy;
  url: string;
};

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

const SERVICE_CHECKS = {
  // 401 authentication_error = invalid key; missing permission is 403 permission_error.
  anthropic: {
    headers: (key) => ({ "anthropic-version": "2023-06-01", "x-api-key": key }),
    unauthorized: "invalid_key",
    url: "https://api.anthropic.com/v1/models?limit=1",
  },
  // DeepSeek documents 401 as "wrong API key"; it has no scoped keys.
  deepseek: {
    headers: bearer,
    unauthorized: "invalid_key",
    url: "https://api.deepseek.com/models",
  },
  // OpenAI-compatible errors: `invalid_api_key` for a bad key.
  groq: {
    headers: bearer,
    unauthorized: "error_code",
    url: "https://api.groq.com/openai/v1/models",
  },
  mistral: { headers: bearer, unauthorized: "ambiguous", url: "https://api.mistral.ai/v1/models" },
  // Restricted keys without the Models read permission also get a 401, with a different code.
  openai: { headers: bearer, unauthorized: "error_code", url: "https://api.openai.com/v1/models" },
  // OpenRouter's model list is public; the key endpoint is the authenticated read,
  // and every key may read its own record, so a 401 means the key is invalid.
  openrouter: {
    headers: bearer,
    unauthorized: "invalid_key",
    url: "https://openrouter.ai/api/v1/key",
  },
} as const satisfies Record<ProviderKeyService, ServiceCheck>;

export type ProviderKeyCheckOptions = {
  fetch?: typeof fetch;
  timeoutMs?: number;
};

export async function checkProviderKey(
  target: ProviderKeyTarget,
  key: string,
  options: ProviderKeyCheckOptions = {},
): Promise<ProviderKeyCheckResult> {
  const service = providerKeyServiceFor(target);
  if (!service) {
    return {
      message: `${notSupportedSubject(target)} can’t be checked automatically. Your first run will confirm it works.`,
      reason: "not_supported",
      retryable: false,
      service: null,
      status: "unverifiable",
    };
  }

  const check = SERVICE_CHECKS[service];
  const fetchImpl = options.fetch ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? PROVIDER_KEY_CHECK_TIMEOUT_MS);

  let status: number;
  let invalidKeyCode = false;
  try {
    const response = await fetchImpl(check.url, {
      cache: "no-store",
      headers: { Accept: "application/json", ...check.headers(key) },
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
    status = response.status;
    if (status === 401 && check.unauthorized === "error_code") {
      invalidKeyCode = (await readErrorCode(response)) === "invalid_api_key";
    } else {
      // Release the connection without reading the provider's body.
      await response.body?.cancel().catch(() => undefined);
    }
  } catch {
    return unverifiable(service, timedOut ? "timeout" : "unreachable");
  } finally {
    clearTimeout(timer);
  }

  const label = PROVIDER_KEY_SERVICE_LABELS[service];
  if (status >= 200 && status < 300) {
    return { message: `${label} accepted this key.`, service, status: "verified" };
  }
  const invalidKey =
    status === 401 &&
    (check.unauthorized === "invalid_key" ||
      (check.unauthorized === "error_code" && invalidKeyCode));
  if (invalidKey) {
    return {
      message: `${label} rejected this key. Check that you copied the whole key and that it hasn’t been revoked or disabled.`,
      service,
      status: "rejected",
    };
  }
  if (status === 401 || status === 403) return unverifiable(service, "access_denied");
  if (status === 429) return unverifiable(service, "rate_limited");
  if (status >= 500) return unverifiable(service, "provider_error");
  return unverifiable(service, "unexpected_response");
}

function unverifiable(
  service: ProviderKeyService,
  reason: Exclude<ProviderKeyUnverifiableReason, "not_supported">,
): ProviderKeyCheckResult {
  const label = PROVIDER_KEY_SERVICE_LABELS[service];
  const messages = {
    access_denied: `${label} didn’t allow this check, so Wallie couldn’t confirm the key. This can happen with a key restricted to fewer permissions.`,
    provider_error: `${label} returned a server error.`,
    rate_limited: `${label} is limiting requests right now.`,
    timeout: `${label} didn’t respond in time.`,
    unexpected_response: `${label} returned a response Wallie couldn’t interpret.`,
    unreachable: `Wallie couldn’t reach ${label}.`,
  } satisfies Record<typeof reason, string>;
  return {
    message: messages[reason],
    reason,
    retryable: reason !== "access_denied",
    service,
    status: "unverifiable",
  };
}

const ERROR_BODY_LIMIT_BYTES = 4_096;

/**
 * Read at most a few KB of an error body and return only a string `error.code`.
 * Nothing else from the body is returned, retained or logged.
 */
async function readErrorCode(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < ERROR_BODY_LIMIT_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (size > ERROR_BODY_LIMIT_BYTES) return null;
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const error =
      parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : null;
    const code = error && typeof error === "object" ? (error as { code?: unknown }).code : null;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

function notSupportedSubject(target: ProviderKeyTarget): string {
  switch (target.kind) {
    case "codex_access_token":
      return "Codex access tokens";
    case "opencode_zen_api_key":
      return "OpenCode Zen keys";
    case "opencode_provider_api_key":
      return `Keys for the “${target.providerId}” provider`;
    case "anthropic_api_key":
      return "Anthropic API keys";
    case "openai_api_key":
      return "OpenAI API keys";
  }
}
