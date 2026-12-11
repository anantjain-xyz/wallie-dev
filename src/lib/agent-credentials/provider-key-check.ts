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
 * only the status code is read, and the result carries Wallie's own wording.
 */

export const PROVIDER_KEY_CHECK_TIMEOUT_MS = 5_000;

type ServiceCheck = {
  headers: (key: string) => Record<string, string>;
  url: string;
};

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

const SERVICE_CHECKS = {
  anthropic: {
    headers: (key) => ({ "anthropic-version": "2023-06-01", "x-api-key": key }),
    url: "https://api.anthropic.com/v1/models?limit=1",
  },
  deepseek: { headers: bearer, url: "https://api.deepseek.com/models" },
  groq: { headers: bearer, url: "https://api.groq.com/openai/v1/models" },
  mistral: { headers: bearer, url: "https://api.mistral.ai/v1/models" },
  openai: { headers: bearer, url: "https://api.openai.com/v1/models" },
  // OpenRouter's model list is public; the key endpoint is the authenticated read.
  openrouter: { headers: bearer, url: "https://openrouter.ai/api/v1/key" },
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
  try {
    const response = await fetchImpl(check.url, {
      cache: "no-store",
      headers: { Accept: "application/json", ...check.headers(key) },
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
    status = response.status;
    // Release the connection without reading the provider's body.
    await response.body?.cancel().catch(() => undefined);
  } catch {
    return unverifiable(service, timedOut ? "timeout" : "unreachable");
  } finally {
    clearTimeout(timer);
  }

  const label = PROVIDER_KEY_SERVICE_LABELS[service];
  if (status >= 200 && status < 300) {
    return { message: `${label} accepted this key.`, service, status: "verified" };
  }
  if (status === 401 || status === 403) {
    return {
      message: `${label} rejected this key. Check that you copied the whole key and that it hasn’t been revoked or disabled.`,
      service,
      status: "rejected",
    };
  }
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
    provider_error: `${label} returned a server error.`,
    rate_limited: `${label} is limiting requests right now.`,
    timeout: `${label} didn’t respond in time.`,
    unexpected_response: `${label} returned a response Wallie couldn’t interpret.`,
    unreachable: `Wallie couldn’t reach ${label}.`,
  } satisfies Record<typeof reason, string>;
  return { message: messages[reason], reason, retryable: true, service, status: "unverifiable" };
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
