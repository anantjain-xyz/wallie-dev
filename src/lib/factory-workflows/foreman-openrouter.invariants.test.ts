import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createOpenRouterForemanProvider } from "./foreman-openrouter";
import { foremanMessages, foremanPin as pin, foremanTicket } from "./foreman-ticket.fixtures";

const modelId = "anthropic/claude-opus-5.5";
const issue = foremanTicket({
  agentProvider: "opencode",
  model: `openrouter/${modelId}`,
  encryptedCredential: "synthetic-ciphertext",
});

type Endpoint = {
  pricing: { prompt: string; completion: string };
  supported_parameters?: string[];
};
type Body = Record<string, unknown> & {
  max_tokens: number;
  provider: { require_parameters: boolean; max_price: { prompt: number; completion: number } };
};

/** Prices are whole nano-dollars per token, low enough that the reserve always covers a call. */
const usdPerToken = (nano: number) => (nano / 1e9).toFixed(9);
const endpoint: fc.Arbitrary<Endpoint> = fc.record(
  {
    pricing: fc.record({
      prompt: fc.integer({ min: 0, max: 5_000 }).map(usdPerToken),
      completion: fc.integer({ min: 0, max: 25_000 }).map(usdPerToken),
    }),
    supported_parameters: fc.subarray(["max_tokens", "response_format", "temperature", "tools"]),
  },
  { requiredKeys: ["pricing"] },
);

/** Runs one foreman attempt against the endpoint list and returns the paid requests it sent. */
async function attempt(endpoints: Endpoint[]) {
  const paid: Body[] = [];
  const infer = createOpenRouterForemanProvider({
    issued: issue,
    pin,
    decrypt: () => "sk-or-v1-foremanOpenRouterFixtureOnlyKey0123456789",
    fetcher: async (url, init) => {
      if (String(url).endsWith("/endpoints"))
        return Response.json({ data: { id: modelId, endpoints } });
      paid.push(JSON.parse(String(init?.body)) as Body);
      return Response.json({
        id: "gen-fixture",
        model: modelId,
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "{}" } }],
        usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50, cost: 0.001 },
      });
    },
  });
  const outcome = await infer({
    profile: {
      modelId: issue.model,
      providerRoute: "openrouter",
      encryptedCredential: issue.encryptedCredential,
    },
    messages: foremanMessages(issue),
    toolChoice: "none",
    maxOutputTokens: issue.maxOutputTokens,
    signal: new AbortController().signal,
  });
  return { status: outcome.status, paid };
}

describe("OpenRouter foreman invariants", () => {
  // Fix: daeb4989 (#1266)
  it("pays only for endpoints that honour every parameter it sends, max_tokens included, and caps the price at the dearest of them", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(endpoint, { minLength: 1, maxLength: 5 }), async (endpoints) => {
        const { status, paid } = await attempt(endpoints);
        const supports = (parameters: string[]) =>
          endpoints.filter(({ supported_parameters = [] }) =>
            parameters.every((parameter) => supported_parameters.includes(parameter)),
          );
        if (supports(["max_tokens"]).length === 0) {
          expect({ status, paid }).toEqual({ status: "blocked", paid: [] });
          return;
        }

        expect({ status, calls: paid.length }).toEqual({ status: "completed", calls: 1 });
        const { max_tokens, provider, ...body } = paid[0]!;
        expect(max_tokens).toBeGreaterThan(0);
        expect(max_tokens).toBeLessThanOrEqual(issue.maxOutputTokens);
        expect(provider.require_parameters).toBe(true);

        const honouring = supports([
          "max_tokens",
          ...("response_format" in body ? ["response_format"] : []),
        ]);
        const dearest = (kind: "prompt" | "completion") =>
          Math.max(...honouring.map(({ pricing }) => Number(pricing[kind]) * 1e6));
        expect(provider.max_price.prompt).toBeCloseTo(dearest("prompt"), 6);
        expect(provider.max_price.completion).toBeCloseTo(dearest("completion"), 6);
      }),
      { numRuns: 200 },
    );
  });
});
