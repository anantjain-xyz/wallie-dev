import { describe, expect, it } from "vitest";

import {
  BENCHMARK_INFERENCE_PROVIDERS,
  benchmarkInferenceModelKey,
  benchmarkInferenceNativeModel,
  benchmarkInferenceProviderForModelKey,
  benchmarkInferenceProviderForRunner,
  benchmarkInferenceRelayTarget,
  benchmarkInferenceUpstreamModel,
  getBenchmarkInferenceProvider,
  QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
} from "./inference-providers";
import { QUALIFIED_BENCHMARK_RUNNERS } from "./qualified-trial-contracts";

const openai = BENCHMARK_INFERENCE_PROVIDERS.openai;
const openrouter = BENCHMARK_INFERENCE_PROVIDERS.openrouter;

describe("benchmark inference provider registry", () => {
  it("holds the OpenAI Responses provider and the OpenRouter chat provider", () => {
    expect(Object.keys(BENCHMARK_INFERENCE_PROVIDERS)).toEqual(["openai", "openrouter"]);
    expect(QUALIFIED_BENCHMARK_INFERENCE_PROVIDER).toBe(openai);
    expect(QUALIFIED_BENCHMARK_RUNNERS).toEqual(["openai-responses-v1", "openrouter-chat-v1"]);
    expect(openrouter).toMatchObject({
      providerId: "openrouter",
      displayName: "OpenRouter",
      runnerRevision: "openrouter-chat-v1",
      wireProtocol: "openai-chat-completions",
      inferenceUrl: "https://openrouter.ai/api/v1/chat/completions",
      relayPath: "/api/internal/benchmark-openrouter",
      observedModelSource: "response.model",
      modelPinning: "provider-unpinned",
      harnesses: ["opencode"],
      opencode: { npm: "@ai-sdk/openai-compatible", baseURL: "https://openrouter.ai/api/v1" },
    });
    expect("codex" in openrouter).toBe(false);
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
        ...("codex" in provider ? [provider.codex.baseURL] : []),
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

  it("resolves OpenRouter keys whose upstream id contains a slash", () => {
    const key = "openrouter/google/gemini-3.5-flash";
    expect(benchmarkInferenceProviderForModelKey(key)).toBe(openrouter);
    expect(benchmarkInferenceUpstreamModel(key)).toBe("google/gemini-3.5-flash");
    expect(benchmarkInferenceModelKey(openrouter, "google/gemini-3.5-flash")).toBe(key);
    expect(benchmarkInferenceNativeModel(openrouter, "opencode", "google/gemini-3.5-flash")).toBe(
      key,
    );
    expect(benchmarkInferenceProviderForRunner("openrouter-chat-v1")).toBe(openrouter);
    expect(benchmarkInferenceRelayTarget("https://openrouter.ai/api/v1/chat/completions")).toEqual({
      provider: openrouter,
      endpoint: "inference",
    });
    expect(benchmarkInferenceRelayTarget("https://openrouter.ai/api/v1/models")).toBeUndefined();
  });

  it("accepts OpenRouter vendor model ids without aliases or variants", () => {
    for (const model of [
      "google/gemini-3.5-flash",
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-chat-v3.1",
      "openai/gpt-4.1-2025-04-14",
    ])
      expect(openrouter.modelIdPattern.test(model)).toBe(true);
    for (const model of [
      "gemini-3.5-flash",
      "~google/gemini-neon-latest",
      "google/gemini-3.5-flash:batch",
      "deepseek/deepseek-v4-flash:free",
      "google/gemini/extra",
      "Google/gemini-3.5-flash",
    ])
      expect(openrouter.modelIdPattern.test(model)).toBe(false);
    expect(openrouter.apiKeyPattern.test("sk-or-v1-0123456789abcdef")).toBe(true);
    expect(openrouter.apiKeyPattern.test("sk-proj-0123456789abcdef")).toBe(false);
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
