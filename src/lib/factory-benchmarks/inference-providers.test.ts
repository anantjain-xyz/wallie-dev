import { describe, expect, it } from "vitest";

import {
  BENCHMARK_INFERENCE_PROVIDERS,
  benchmarkInferenceModelKey,
  benchmarkInferenceNativeModel,
  benchmarkInferenceProviderForModelKey,
  benchmarkInferenceProviderForRunner,
  benchmarkInferenceRelayTarget,
  getBenchmarkInferenceProvider,
  QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
} from "./inference-providers";
import { QUALIFIED_BENCHMARK_RUNNERS } from "./qualified-trial-contracts";

const openai = BENCHMARK_INFERENCE_PROVIDERS.openai;

describe("benchmark inference provider registry", () => {
  it("holds exactly the OpenAI Responses provider", () => {
    expect(Object.keys(BENCHMARK_INFERENCE_PROVIDERS)).toEqual(["openai"]);
    expect(QUALIFIED_BENCHMARK_INFERENCE_PROVIDER).toBe(openai);
    expect(QUALIFIED_BENCHMARK_RUNNERS).toEqual(["openai-responses-v1"]);
    expect(openai).toMatchObject({
      providerId: "openai",
      displayName: "OpenAI",
      runnerRevision: "openai-responses-v1",
      wireProtocol: "openai-responses",
      relayPath: "/api/internal/benchmark-openai",
      harnesses: ["codex", "opencode"],
    });
  });

  it("keeps every provider keyed by its id and its URLs on its upstream host", () => {
    for (const [key, provider] of Object.entries(BENCHMARK_INFERENCE_PROVIDERS)) {
      expect(provider.providerId).toBe(key);
      expect(new URL(provider.upstreamOrigin).host).toBe(provider.upstreamHost);
      for (const url of [
        provider.inferenceUrl,
        provider.bindUrl,
        provider.isolationProbe.url,
        provider.opencode.baseURL,
        provider.codex.baseURL,
      ])
        expect(new URL(url).origin).toBe(provider.upstreamOrigin);
      expect(provider.isolationProbe.url).not.toBe(provider.inferenceUrl);
    }
  });

  it("looks providers up by id, runner revision, and canonical model key", () => {
    expect(getBenchmarkInferenceProvider("openai")).toBe(openai);
    expect(benchmarkInferenceProviderForRunner("openai-responses-v1")).toBe(openai);
    expect(benchmarkInferenceProviderForModelKey("openai/gpt-4.1-2025-04-14")).toBe(openai);
    expect(benchmarkInferenceModelKey(openai, "gpt-4.1-2025-04-14")).toBe(
      "openai/gpt-4.1-2025-04-14",
    );
    expect(benchmarkInferenceNativeModel(openai, "codex", "gpt-4.1-2025-04-14")).toBe(
      "gpt-4.1-2025-04-14",
    );
    expect(benchmarkInferenceNativeModel(openai, "opencode", "gpt-4.1-2025-04-14")).toBe(
      "openai/gpt-4.1-2025-04-14",
    );
  });

  it.each(["", "deepseek", "OpenAI", "toString", "__proto__", "constructor"])(
    "returns nothing for the unknown provider id %j",
    (providerId) => {
      expect(getBenchmarkInferenceProvider(providerId)).toBeUndefined();
      expect(benchmarkInferenceProviderForModelKey(`${providerId}/gpt-4.1-2025-04-14`)).toBe(
        undefined,
      );
    },
  );

  it.each(["", "recorded-fixture-v1", "openai-responses-v2", "openai"])(
    "returns nothing for the unknown runner revision %j",
    (runnerRevision) => {
      expect(benchmarkInferenceProviderForRunner(runnerRevision)).toBeUndefined();
    },
  );

  it.each(["gpt-4.1-2025-04-14", "/openai", "openai"])(
    "returns nothing for the model key %j without a provider prefix",
    (modelKey) => {
      expect(benchmarkInferenceProviderForModelKey(modelKey)).toBeUndefined();
    },
  );

  it("matches only the exact relay surface", () => {
    expect(
      benchmarkInferenceRelayTarget("https://api.openai.com/.well-known/wallie-benchmark-bind"),
    ).toEqual({ provider: openai, endpoint: "bind" });
    expect(benchmarkInferenceRelayTarget("https://api.openai.com/v1/responses")).toEqual({
      provider: openai,
      endpoint: "inference",
    });
    for (const url of [
      "https://api.openai.com/v1/files",
      "https://api.openai.com/v1/responses/",
      "https://api.openai.com/v1/responses?stream=true",
      "http://api.openai.com/v1/responses",
    ])
      expect(benchmarkInferenceRelayTarget(url)).toBeUndefined();
  });

  it("accepts only dated upstream snapshots", () => {
    expect(openai.modelIdPattern.test("gpt-4.1-2025-04-14")).toBe(true);
    for (const model of [
      "gpt-4.1",
      "o3-2025-04-16",
      "openai/gpt-4.1-2025-04-14",
      "gpt-4.1-25-04-14",
    ])
      expect(openai.modelIdPattern.test(model)).toBe(false);
  });
});
