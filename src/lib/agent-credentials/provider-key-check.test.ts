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
  /** How the service's 401 is read: always invalid, by error.code, or never conclusive. */
  on401: "invalid_key" | "error_code" | "ambiguous";
  target: ProviderKeyTarget;
  url: string;
}> = [
  {
    authHeader: ["x-api-key", KEY],
    label: "Anthropic",
    on401: "invalid_key",
    target: { kind: "anthropic_api_key" },
    url: "https://api.anthropic.com/v1/models?limit=1",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "OpenAI",
    on401: "error_code",
    target: { kind: "openai_api_key" },
    url: "https://api.openai.com/v1/models",
  },
  {
    authHeader: ["x-api-key", KEY],
    label: "Anthropic",
    on401: "invalid_key",
    target: { kind: "opencode_provider_api_key", providerId: "anthropic" },
    url: "https://api.anthropic.com/v1/models?limit=1",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "OpenAI",
    on401: "error_code",
    target: { kind: "opencode_provider_api_key", providerId: "openai" },
    url: "https://api.openai.com/v1/models",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "OpenRouter",
    on401: "invalid_key",
    target: { kind: "opencode_provider_api_key", providerId: "openrouter" },
    url: "https://openrouter.ai/api/v1/key",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "Groq",
    on401: "error_code",
    target: { kind: "opencode_provider_api_key", providerId: "groq" },
    url: "https://api.groq.com/openai/v1/models",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "Mistral",
    on401: "ambiguous",
    target: { kind: "opencode_provider_api_key", providerId: "mistral" },
    url: "https://api.mistral.ai/v1/models",
  },
  {
    authHeader: ["Authorization", `Bearer ${KEY}`],
    label: "DeepSeek",
    on401: "invalid_key",
    target: { kind: "opencode_provider_api_key", providerId: "deepseek" },
    url: "https://api.deepseek.com/models",
  },
];

describe("checkProviderKey", () => {
  describe.each(cases)("$label via $target.kind", ({ authHeader, label, on401, target, url }) => {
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

    it("reports 403 as unverifiable, never rejected, and saves the key", async () => {
      const result = await checkProviderKey(target, KEY, { fetch: respond(403) });

      expect(result).toEqual(
        expect.objectContaining({
          reason: "access_denied",
          retryable: false,
          status: "unverifiable",
        }),
      );
      expect(result.message).toMatch(new RegExp(`^${label} didn’t allow this check`));
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(JSON.stringify(result)).not.toContain("provider detail");
    });

    it("reports a 401 with an invalid_api_key code per the service's policy", async () => {
      const body = JSON.stringify({ error: { code: "invalid_api_key", message: `bad ${KEY}` } });
      const result = await checkProviderKey(target, KEY, { fetch: respond(401, body) });

      if (on401 === "ambiguous") {
        expect(result).toEqual(
          expect.objectContaining({ reason: "access_denied", status: "unverifiable" }),
        );
      } else {
        expect(result.status).toBe("rejected");
        expect(result.message).toMatch(new RegExp(`^${label} rejected this key\\.`));
      }
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(JSON.stringify(result)).not.toContain("bad ");
    });

    it("treats a 401 without an invalid-key code as conclusive only when the service documents it", async () => {
      const body = JSON.stringify({
        error: {
          code: null,
          message: "You have insufficient permissions. Missing scopes: api.model.read",
        },
      });
      const result = await checkProviderKey(target, KEY, { fetch: respond(401, body) });

      expect(result.status).toBe(on401 === "invalid_key" ? "rejected" : "unverifiable");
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

describe("restricted and oversized OpenAI 401 responses", () => {
  it("saves a restricted OpenAI key that cannot list models", async () => {
    const body = JSON.stringify({
      error: {
        code: null,
        message:
          "You have insufficient permissions for this operation. Missing scopes: api.model.read.",
        type: "invalid_request_error",
      },
    });

    const result = await checkProviderKey({ kind: "openai_api_key" }, KEY, {
      fetch: respond(401, body),
    });

    expect(result).toEqual({
      message:
        "OpenAI didn’t allow this check, so Wallie couldn’t confirm the key. This can happen with a key restricted to fewer permissions.",
      reason: "access_denied",
      retryable: false,
      service: "openai",
      status: "unverifiable",
    });
  });

  it("does not trust an invalid_api_key code beyond the size cap", async () => {
    const body = JSON.stringify({
      error: { code: "invalid_api_key", message: "x".repeat(10_000) },
    });

    const result = await checkProviderKey({ kind: "openai_api_key" }, KEY, {
      fetch: respond(401, body),
    });

    expect(result.status).toBe("unverifiable");
  });

  it("treats a non-JSON 401 body as unverifiable", async () => {
    const result = await checkProviderKey({ kind: "openai_api_key" }, KEY, {
      fetch: respond(401, "<html>denied</html>"),
    });

    expect(result.status).toBe("unverifiable");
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
