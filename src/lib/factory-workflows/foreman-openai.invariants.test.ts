import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createOpenAiReadOnlyInference } from "./foreman-openai";

/** The Responses API answers 400 to any smaller max_output_tokens. */
const PROVIDER_MINIMUM = 16;
/** Published prices in billionths of a dollar per token. */
const PRICES = {
  "gpt-5.4-mini": { input: 750, output: 4_500 },
  "gpt-5.5": { input: 5_000, output: 30_000 },
  "gpt-6.3-astra": { input: 8_000, output: 40_000 },
} as const;

const limit = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 40 }) },
  { weight: 1, arbitrary: fc.constantFrom(15, 16, 17) },
  { weight: 2, arbitrary: fc.integer({ min: 41, max: 4_096 }) },
);

describe("OpenAI foreman inference", () => {
  // Fix: 043b58c3 (#131)
  it("asks for at least the provider's minimum output, or asks for nothing, whichever budget is smallest", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...(Object.keys(PRICES) as (keyof typeof PRICES)[])),
        fc.integer({ min: 1, max: 500 }),
        fc.record({ requested: limit, tokensLeft: limit, affordable: limit }),
        fc.double({ min: 0.1, max: 0.9, noNaN: true }),
        async (model, inputTokens, { requested, tokensLeft, affordable }, change) => {
          const price = PRICES[model];
          const reservedTokens = inputTokens + tokensLeft;
          const asked: unknown[] = [];
          const fetcher: typeof fetch = async (url, init) => {
            if (String(url).endsWith("/input_tokens"))
              return Response.json({ object: "response.input_tokens", input_tokens: inputTokens });
            const limitSent: unknown = JSON.parse(String(init?.body)).max_output_tokens;
            asked.push(limitSent);
            return Response.json({ error: {} }, { status: 400 });
          };
          const infer = createOpenAiReadOnlyInference({
            permit: {
              model,
              encryptedCredential: "sealed-credential",
              reservedTokens,
              // Pays for the input, the affordable output and part of one more token.
              reservedCostUsd:
                (inputTokens * price.input + (affordable + change) * price.output) / 1e9,
              maxInputBytes: 49_152,
              maxOutputTokens: 4_096,
              deadlineAt: new Date(Date.now() + 60_000).toISOString(),
            },
            fetcher,
            decrypt: () => "sk-proj-fixture_only_key_0123456789",
          });
          const outcome = await infer({
            messages: [
              { role: "system", content: "Return a plan." },
              { role: "user", content: "Task" },
            ],
            maxOutputTokens: requested,
            signal: new AbortController().signal,
          });

          const smallest = Math.min(requested, tokensLeft, affordable);
          const allowed = smallest >= PROVIDER_MINIMUM && requested <= reservedTokens;
          expect(asked).toEqual(allowed ? [smallest] : []);
          expect(outcome.status).toBe("blocked");
        },
      ),
      { numRuns: 200 },
    );
  });
});
