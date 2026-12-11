import { describe, expect, it, vi } from "vitest";

import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import {
  providerKeyServiceFor,
  readProviderKeyVerification,
  toProviderKeyVerification,
  type ProviderKeyTarget,
} from "@/lib/agent-credentials/provider-key-check-contracts";

const KEY = "sk-test-secret-value-0123456789";

function respond(status: number, body = `{"error":"provider detail with ${KEY}"}`) {
  return vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
}

const cases: Array<{
  authHeader: [string, string];
  label: string;
  target: ProviderKeyTarget;
  url: string;
}> = [
  {
    authHeader: ["x-api-key", KEY],
    label: "Anthropic",
    target: { kind: "anthropic_api_key" },
    url: "https://api.anthropic.com/v1/models?limit=1",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "OpenAI",
    target: { kind: "openai_api_key" },
    url: "https://api.openai.com/v1/models",
  },
  {
    authHeader: ["x-api-key", KEY],
    label: "Anthropic",
    target: { kind: "opencode_provider_api_key", providerId: "anthropic" },
    url: "https://api.anthropic.com/v1/models?limit=1",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "OpenAI",
    target: { kind: "opencode_provider_api_key", providerId: "openai" },
    url: "https://api.openai.com/v1/models",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "OpenRouter",
    target: { kind: "opencode_provider_api_key", providerId: "openrouter" },
    url: "https://openrouter.ai/api/v1/key",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "Groq",
    target: { kind: "opencode_provider_api_key", providerId: "groq" },
    url: "https://api.groq.com/openai/v1/models",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "Mistral",
    target: { kind: "opencode_provider_api_key", providerId: "mistral" },
    url: "https://api.mistral.ai/v1/models",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "DeepSeek",
    target: { kind: "opencode_provider_api_key", providerId: "deepseek" },
    url: "https://api.deepseek.com/models",
  },
];

describe("checkProviderKey", () => {
  describe.each(cases)("$label via $target.kind", ({ authHeader, label, target, url }) => {
    it("sends one read-only request to the fixed official endpoint", async () => {
      const fetchMock = respond(200, "{}");

      await checkProviderKey(target, KEY, { fetch: fetchMock });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = fetchMock.mock.calls[0]!;
      expect(calledUrl).toBe(url);
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("manual");
      expect(init?.body).toBeUndefined();
      expect((init?.headers as Record<string, string>)[authHeader[0]]).toBe(authHeader[1]);
    });

    it("reports a 2xx as verified", async () => {
      await expect(checkProviderKey(target, KEY, { fetch: respond(200, "{}") })).resolves.toEqual(
        expect.objectContaining({ message: `${label} accepted this key.`, status: "verified" }),
      );
    });

    it.each([401, 403])("reports %i as rejected without echoing the provider", async (status) => {
      const result = await checkProviderKey(target, KEY, { fetch: respond(status) });

      expect(result.status).toBe("rejected");
      expect(result.message).toMatch(new RegExp(`^${label} rejected this key\\.`));
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(JSON.stringify(result)).not.toContain("provider detail");
    });

    it.each([
      [429, "rate_limited"],
      [500, "provider_error"],
      [503, "provider_error"],
      [404, "unexpected_response"],
      [302, "unexpected_response"],
    ] as const)("reports %i as unverifiable (%s) and retryable", async (status, reason) => {
      const result = await checkProviderKey(target, KEY, { fetch: respond(status) });

      expect(result).toEqual(
        expect.objectContaining({ reason, retryable: true, status: "unverifiable" }),
      );
      expect(JSON.stringify(result)).not.toContain(KEY);
    });

    it("reports a network failure as unreachable", async () => {
      const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError(`failed ${KEY}`));

      const result = await checkProviderKey(target, KEY, { fetch: fetchMock });

      expect(result).toEqual({
        message: `Wallie couldn’t reach ${label}.`,
        reason: "unreachable",
        retryable: true,
        service: expect.any(String),
        status: "unverifiable",
      });
    });

    it("aborts and reports a timeout when the provider is slow", async () => {
      const fetchMock = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );

      const result = await checkProviderKey(target, KEY, { fetch: fetchMock, timeoutMs: 5 });

      expect(result).toEqual(
        expect.objectContaining({
          message: `${label} didn’t respond in time.`,
          reason: "timeout",
          status: "unverifiable",
        }),
      );
    });
  });

  it.each<[ProviderKeyTarget, string]>([
    [{ kind: "codex_access_token" }, "Codex access tokens can’t be checked automatically."],
    [{ kind: "opencode_zen_api_key" }, "OpenCode Zen keys can’t be checked automatically."],
    [
      { kind: "opencode_provider_api_key", providerId: "my-gateway" },
      "Keys for the “my-gateway” provider can’t be checked automatically.",
    ],
  ])("skips the network for %j and says it is not verified", async (target, message) => {
    const fetchMock = respond(200, "{}");

    const result = await checkProviderKey(target, KEY, { fetch: fetchMock });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      message: expect.stringContaining(message),
      reason: "not_supported",
      retryable: false,
      service: null,
      status: "unverifiable",
    });
  });
});

describe("providerKeyServiceFor", () => {
  it("does not resolve inherited object keys as provider ids", () => {
    expect(
      providerKeyServiceFor({ kind: "opencode_provider_api_key", providerId: "constructor" }),
    ).toBeNull();
  });
});

describe("provider key verification wire format", () => {
  it("round-trips without provider details", () => {
    const wire = toProviderKeyVerification(
      {
        message: "Wallie couldn’t reach OpenAI.",
        reason: "unreachable",
        retryable: true,
        service: "openai",
        status: "unverifiable",
      },
      "2026-12-11T00:00:00.000Z",
    );

    expect(wire).toEqual({
      checkedAt: "2026-12-11T00:00:00.000Z",
      message: "Wallie couldn’t reach OpenAI.",
      retryable: true,
      status: "unverifiable",
    });
    expect(readProviderKeyVerification(wire)).toEqual(wire);
    expect(readProviderKeyVerification({ status: "ok" })).toBeNull();
    expect(readProviderKeyVerification(undefined)).toBeNull();
  });
});
