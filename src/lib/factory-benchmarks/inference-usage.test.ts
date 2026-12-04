import { describe, expect, it } from "vitest";

import { BENCHMARK_INFERENCE_PROVIDERS } from "./inference-providers";
import { readBenchmarkInferenceUsage } from "./inference-usage";

const openai = BENCHMARK_INFERENCE_PROVIDERS.openai;

describe("benchmark inference usage", () => {
  it("reads OpenAI Responses cached-input and reasoning details", () => {
    expect(
      readBenchmarkInferenceUsage(openai, {
        input_tokens: 1200,
        input_tokens_details: { cached_tokens: 1024 },
        output_tokens: 300,
        output_tokens_details: { reasoning_tokens: 128 },
        total_tokens: 1500,
      }),
    ).toEqual({
      inputTokens: 1200,
      outputTokens: 300,
      cachedInputTokens: 1024,
      reasoningOutputTokens: 128,
    });
  });

  it("keeps reported zero details as zero", () => {
    expect(
      readBenchmarkInferenceUsage(openai, {
        input_tokens: 10,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 4,
        output_tokens_details: { reasoning_tokens: 0 },
      }),
    ).toEqual({ inputTokens: 10, outputTokens: 4, cachedInputTokens: 0, reasoningOutputTokens: 0 });
  });

  it("treats missing details as unknown, never zero", () => {
    for (const usage of [
      { input_tokens: 10, output_tokens: 4 },
      {
        input_tokens: 10,
        output_tokens: 4,
        input_tokens_details: null,
        output_tokens_details: null,
      },
      { input_tokens: 10, output_tokens: 4, input_tokens_details: {}, output_tokens_details: {} },
    ]) {
      const result = readBenchmarkInferenceUsage(openai, usage);
      expect(result).toEqual({ inputTokens: 10, outputTokens: 4 });
      expect(result).not.toHaveProperty("cachedInputTokens");
      expect(result).not.toHaveProperty("reasoningOutputTokens");
    }
  });

  it.each([
    ["a string count", { cached_tokens: "4" }, { reasoning_tokens: "2" }],
    ["a negative count", { cached_tokens: -1 }, { reasoning_tokens: -1 }],
    ["a fractional count", { cached_tokens: 1.5 }, { reasoning_tokens: 0.5 }],
    ["a count above the total", { cached_tokens: 11 }, { reasoning_tokens: 5 }],
    ["a count beyond int4", { cached_tokens: 2_147_483_648 }, { reasoning_tokens: 2 ** 31 }],
    ["a detail array", [4], [2]],
    ["a scalar detail", 4, 2],
  ])("keeps valid totals and drops %s as unknown", (_case, inputDetails, outputDetails) => {
    expect(
      readBenchmarkInferenceUsage(openai, {
        input_tokens: 10,
        input_tokens_details: inputDetails,
        output_tokens: 4,
        output_tokens_details: outputDetails,
      }),
    ).toEqual({ inputTokens: 10, outputTokens: 4 });
  });

  it("keeps one valid detail when the other is malformed", () => {
    expect(
      readBenchmarkInferenceUsage(openai, {
        input_tokens: 10,
        input_tokens_details: { cached_tokens: 6 },
        output_tokens: 4,
        output_tokens_details: { reasoning_tokens: "x" },
      }),
    ).toEqual({ inputTokens: 10, outputTokens: 4, cachedInputTokens: 6 });
  });

  it.each([
    ["absent usage", undefined],
    ["null usage", null],
    ["missing output", { input_tokens: 10, input_tokens_details: { cached_tokens: 4 } }],
    ["malformed input", { input_tokens: -1, output_tokens: 4 }],
    ["an inherited total", Object.create({ input_tokens: 10, output_tokens: 4 })],
  ])("reports no usage for %s", (_case, usage) => {
    expect(readBenchmarkInferenceUsage(openai, usage)).toBeUndefined();
  });

  it("reads usage through the provider's own paths", () => {
    const provider = {
      usage: {
        inputTokens: ["prompt_tokens"],
        outputTokens: ["completion_tokens"],
        cachedInputTokens: ["prompt_cache_hit_tokens"],
        reasoningOutputTokens: ["completion_tokens_details", "reasoning_tokens"],
      },
    } as const;
    expect(
      readBenchmarkInferenceUsage(provider, {
        prompt_tokens: 9,
        prompt_cache_hit_tokens: 3,
        completion_tokens: 7,
        completion_tokens_details: { reasoning_tokens: 2 },
      }),
    ).toEqual({ inputTokens: 9, outputTokens: 7, cachedInputTokens: 3, reasoningOutputTokens: 2 });
    expect(readBenchmarkInferenceUsage(provider, { input_tokens: 9, output_tokens: 7 })).toBe(
      undefined,
    );
  });
});
