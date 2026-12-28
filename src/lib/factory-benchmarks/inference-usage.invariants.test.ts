import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createBenchmarkInferenceRelayStore, relayBenchmarkInference } from "./inference-relay";

const model = "gpt-4.1-2025-04-14";
const requestId = "73500000-0000-4000-8000-000000000001";
const maxCount = 2_147_483_647;

/** The arguments the relay sends to the settlement RPC for one upstream usage object. */
async function settledArguments(usage: unknown, streamed: boolean, status: string) {
  const settlements: unknown[] = [];
  const client = {
    rpc: (name: string, args: unknown) => {
      if (name === "finish_factory_benchmark_inference_request") settlements.push(args);
      const data = name.startsWith("begin_")
        ? {
            requestId,
            model,
            deadlineAt: new Date(Date.now() + 30_000).toISOString(),
            encryptedApiKey: "sealed-fixture",
            providerId: "openai",
          }
        : true;
      return { abortSignal: async () => ({ data, error: null }) };
    },
  } as unknown as Parameters<typeof createBenchmarkInferenceRelayStore>[0];
  const response = { model, status, usage };
  const relayed = await relayBenchmarkInference(
    new Request("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer placeholder" },
      body: JSON.stringify({ model, input: "task", ...(streamed ? { stream: true } : {}) }),
    }),
    { teamId: "team_fixture", projectId: "prj_fixture", sandboxId: "sbx_fixture" },
    {
      store: createBenchmarkInferenceRelayStore(client),
      decrypt: () => "provider-fixture",
      fetch: async () =>
        streamed
          ? new Response(
              `event: response.${status}\ndata: ${JSON.stringify({ type: `response.${status}`, response })}\n\n`,
              { headers: { "Content-Type": "text/event-stream" } },
            )
          : Response.json(response),
    },
  );
  await relayed.text().catch(() => undefined);
  return settlements;
}

const total = fc.oneof(fc.nat({ max: 100_000 }), fc.constantFrom(0, 1, maxCount));
const detail = (limit: number) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.nat({ max: limit }).map((count) => ({ count, known: true })) },
    {
      weight: 1,
      arbitrary: fc
        .constantFrom<unknown>(undefined, null, "7", -1, 0.5, limit + 1)
        .map((count) => ({ count, known: false })),
    },
  );
const usageReport = fc.tuple(total, total).chain(([input, output]) =>
  fc.record({
    input: fc.constant(input),
    output: fc.constant(output),
    cached: detail(input),
    reasoning: detail(output),
  }),
);

describe("benchmark inference usage", () => {
  // Fix: 3a1fa312 (#1011)
  it("settles exactly the cached and reasoning counts a response reports, and omits an unknown one", async () => {
    await fc.assert(
      fc.asyncProperty(
        usageReport,
        fc.boolean(),
        fc.constantFrom("completed", "failed"),
        async ({ input, output, cached, reasoning }, streamed, status) => {
          const settlements = await settledArguments(
            {
              input_tokens: input,
              input_tokens_details: { cached_tokens: cached.count },
              output_tokens: output,
              output_tokens_details: { reasoning_tokens: reasoning.count },
            },
            streamed,
            status,
          );
          expect(settlements).toEqual([
            {
              p_request_id: requestId,
              p_status: status,
              p_observed_model: model,
              p_input_tokens: input,
              p_output_tokens: output,
              ...(cached.known ? { p_cached_input_tokens: cached.count } : {}),
              ...(reasoning.known ? { p_reasoning_output_tokens: reasoning.count } : {}),
            },
          ]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
