// Facts about the upstream inference providers the Benchmarks live lane can
// replay against. This module holds no secrets and no behaviour: protocol
// handling (request validation, streaming, usage extraction) lives with the
// code that implements each wire protocol, and reads these facts.

export type BenchmarkInferenceHarness = "codex" | "opencode";

type UsageFieldPath = readonly [string, ...string[]];

/**
 * Where a provider reports token usage, as field paths inside the response's
 * usage object. Input includes the cached share and output includes reasoning,
 * so reasoning is billed once as output; both details are optional and unknown
 * when absent. A provider whose output excludes reasoning needs an adapter
 * that restores this shape before settlement.
 */
export type BenchmarkInferenceUsagePaths = {
  readonly inputTokens: UsageFieldPath;
  readonly outputTokens: UsageFieldPath;
  readonly cachedInputTokens: UsageFieldPath;
  readonly reasoningOutputTokens: UsageFieldPath;
};

/**
 * Where a response reports the model the provider served: its `model` field,
 * its `modelVersion` field, or its `model` together with `system_fingerprint`.
 */
export type BenchmarkInferenceObservedModelSource =
  | "response.model"
  | "modelVersion"
  | "model+fingerprint";

/**
 * `pinned`: every response must report exactly the requested model id.
 * `provider-unpinned`: the provider publishes only moving names. Each request
 * records the identity the provider reports, and a candidate's trials are
 * comparable only while that identity stays the same.
 */
export type BenchmarkInferenceModelPinning = "pinned" | "provider-unpinned";

type BenchmarkInferenceProviderFacts = {
  /** Registry key. Also the OpenCode provider id and the canonical model key prefix. */
  readonly providerId: string;
  /** Provider name as it appears in user-visible copy. */
  readonly displayName: string;
  /** Runner revision pinned on trials and schedules that use this provider. */
  readonly runnerRevision: string;
  /**
   * `openai-responses`: POST /v1/responses with Responses events.
   * `openai-chat-completions`: POST chat/completions with chunk events that
   * end in `[DONE]`.
   */
  readonly wireProtocol: "openai-responses" | "openai-chat-completions";
  readonly upstreamOrigin: string;
  /** Host the sandbox network policy forwards to the relay. */
  readonly upstreamHost: string;
  /** Exact upstream URL the relay forwards inference requests to. */
  readonly inferenceUrl: string;
  /** Control URL the sandbox canary posts to; it never reaches the provider. */
  readonly bindUrl: string;
  /** Provider URL the sandbox probes to prove the relay denies everything else. */
  readonly isolationProbe: { readonly url: string; readonly expectedStatus: number };
  readonly authHeader: { readonly name: string; readonly scheme: string };
  /**
   * Upstream model ids this provider accepts. For a pinned provider these are
   * its pinned ids only; for a provider-unpinned one, the names it serves.
   */
  readonly modelIdPattern: RegExp;
  /** Where the relay reads the model the provider actually served. */
  readonly observedModelSource: BenchmarkInferenceObservedModelSource;
  /** Whether the provider's model ids pin what it serves. */
  readonly modelPinning: BenchmarkInferenceModelPinning;
  readonly usage: BenchmarkInferenceUsagePaths;
  /** App path of the relay route the sandbox proxy forwards to. */
  readonly relayPath: string;
  /** CLIs that may replay against this provider. */
  readonly harnesses: readonly [BenchmarkInferenceHarness, ...BenchmarkInferenceHarness[]];
  readonly opencode: { readonly npm: string; readonly baseURL: string };
  /** Codex settings; only a provider whose harnesses include Codex has them. */
  readonly codex?: {
    readonly providerName: string;
    readonly baseURL: string;
    readonly envKey: string;
    readonly wireApi: string;
  };
  /** Shape of an API key accepted when connecting benchmark inference. */
  readonly apiKeyPattern: RegExp;
};

export const BENCHMARK_INFERENCE_PROVIDERS = {
  openai: {
    providerId: "openai",
    displayName: "OpenAI",
    runnerRevision: "openai-responses-v1",
    wireProtocol: "openai-responses",
    upstreamOrigin: "https://api.openai.com",
    upstreamHost: "api.openai.com",
    inferenceUrl: "https://api.openai.com/v1/responses",
    bindUrl: "https://api.openai.com/.well-known/wallie-benchmark-bind",
    isolationProbe: { url: "https://api.openai.com/v1/files", expectedStatus: 403 },
    authHeader: { name: "Authorization", scheme: "Bearer" },
    modelIdPattern: /^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
    observedModelSource: "response.model",
    modelPinning: "pinned",
    usage: {
      inputTokens: ["input_tokens"],
      outputTokens: ["output_tokens"],
      cachedInputTokens: ["input_tokens_details", "cached_tokens"],
      reasoningOutputTokens: ["output_tokens_details", "reasoning_tokens"],
    },
    relayPath: "/api/internal/benchmark-openai",
    harnesses: ["codex", "opencode"],
    opencode: { npm: "@ai-sdk/openai", baseURL: "https://api.openai.com/v1" },
    codex: {
      providerName: "Wallie OpenAI replay",
      baseURL: "https://api.openai.com/v1",
      envKey: "OPENAI_API_KEY",
      wireApi: "responses",
    },
    apiKeyPattern: /^[A-Za-z0-9_-]+$/,
  },
  // OpenRouter routes each request to one of several upstreams, and its model
  // ids name models that can change without a new id, so it is
  // provider-unpinned: each request records the reported model and the
  // upstream that served it. Gemini, DeepSeek and other vendors' models are
  // reached through this provider; Wallie has no direct Google or DeepSeek
  // provider. Codex speaks only Responses, so only OpenCode replays against it.
  openrouter: {
    providerId: "openrouter",
    displayName: "OpenRouter",
    runnerRevision: "openrouter-chat-v1",
    wireProtocol: "openai-chat-completions",
    upstreamOrigin: "https://openrouter.ai",
    upstreamHost: "openrouter.ai",
    inferenceUrl: "https://openrouter.ai/api/v1/chat/completions",
    bindUrl: "https://openrouter.ai/.well-known/wallie-benchmark-bind",
    isolationProbe: { url: "https://openrouter.ai/api/v1/models", expectedStatus: 403 },
    authHeader: { name: "Authorization", scheme: "Bearer" },
    // `<vendor>/<model>` ids. Moving `~` aliases and `:variant` suffixes,
    // which change routing or pricing, are not accepted. The slash sits in a
    // bracket so the source reads the same in JavaScript and Postgres.
    modelIdPattern: /^[a-z0-9][a-z0-9.-]+[/][a-z0-9][a-z0-9.-]+$/,
    // OpenRouter may serve one id from several upstream hosts. The host is
    // neither pinned nor recorded: results measure the model under
    // OpenRouter's default routing, as a production OpenCode session gets it.
    observedModelSource: "response.model",
    modelPinning: "provider-unpinned",
    usage: {
      inputTokens: ["prompt_tokens"],
      outputTokens: ["completion_tokens"],
      cachedInputTokens: ["prompt_tokens_details", "cached_tokens"],
      reasoningOutputTokens: ["completion_tokens_details", "reasoning_tokens"],
    },
    relayPath: "/api/internal/benchmark-openrouter",
    harnesses: ["opencode"],
    // OpenCode 1 bundles this package, so the sandbox installs nothing.
    opencode: { npm: "@ai-sdk/openai-compatible", baseURL: "https://openrouter.ai/api/v1" },
    apiKeyPattern: /^sk-or-v[0-9]+-[A-Za-z0-9]+$/,
  },
} as const satisfies Record<string, BenchmarkInferenceProviderFacts>;

export type BenchmarkInferenceProviderId = keyof typeof BENCHMARK_INFERENCE_PROVIDERS;
export type BenchmarkInferenceProvider =
  (typeof BENCHMARK_INFERENCE_PROVIDERS)[BenchmarkInferenceProviderId];

/**
 * The default provider for callers that name none and have no candidate in
 * hand: the connection endpoint of an older client. Pin sites never use it; a
 * frozen candidate, schedule or trial resolves its provider from its canonical
 * model key or runner revision.
 */
export const QUALIFIED_BENCHMARK_INFERENCE_PROVIDER = BENCHMARK_INFERENCE_PROVIDERS.openai;

/**
 * Every connection stored before connections were scoped to a provider belongs
 * to this provider, so a permit that names no provider is one of its permits.
 */
export const UNSCOPED_BENCHMARK_INFERENCE_PROVIDER_ID: BenchmarkInferenceProviderId =
  BENCHMARK_INFERENCE_PROVIDERS.openai.providerId;

const providers: readonly BenchmarkInferenceProvider[] = Object.values(
  BENCHMARK_INFERENCE_PROVIDERS,
);

type BenchmarkInferenceRunnerRevision = BenchmarkInferenceProvider["runnerRevision"];

/** Every live runner revision, in registry order. */
export const BENCHMARK_INFERENCE_RUNNER_REVISIONS = providers.map(
  (provider) => provider.runnerRevision,
) as [BenchmarkInferenceRunnerRevision, ...BenchmarkInferenceRunnerRevision[]];

export function getBenchmarkInferenceProvider(
  providerId: string,
): BenchmarkInferenceProvider | undefined {
  return Object.hasOwn(BENCHMARK_INFERENCE_PROVIDERS, providerId)
    ? BENCHMARK_INFERENCE_PROVIDERS[providerId as BenchmarkInferenceProviderId]
    : undefined;
}

export function benchmarkInferenceProviderForRunner(
  runnerRevision: string,
): BenchmarkInferenceProvider | undefined {
  return providers.find((provider) => provider.runnerRevision === runnerRevision);
}

/** Resolve a canonical `provider/model` key, such as an OpenCode model id. */
export function benchmarkInferenceProviderForModelKey(
  modelKey: string,
): BenchmarkInferenceProvider | undefined {
  const separator = modelKey.indexOf("/");
  return separator > 0 ? getBenchmarkInferenceProvider(modelKey.slice(0, separator)) : undefined;
}

/** The live runner revision of a canonical `provider/model` key's provider. */
export function benchmarkInferenceRunnerForModelKey(modelKey: string) {
  return benchmarkInferenceProviderForModelKey(modelKey)?.runnerRevision;
}

export function benchmarkInferenceModelKey(
  provider: BenchmarkInferenceProvider,
  upstreamModel: string,
) {
  return `${provider.providerId}/${upstreamModel}`;
}

/**
 * The upstream model id of a canonical `provider/model` key: everything after
 * the first slash, which may itself contain slashes, or "" without a slash.
 * internal.benchmark_inference_upstream_model reads keys the same way.
 */
export function benchmarkInferenceUpstreamModel(modelKey: string) {
  const separator = modelKey.indexOf("/");
  return separator < 0 ? "" : modelKey.slice(separator + 1);
}

/** The model id a harness passes to its CLI for an upstream model. */
export function benchmarkInferenceNativeModel(
  provider: BenchmarkInferenceProvider,
  harness: BenchmarkInferenceHarness,
  upstreamModel: string,
) {
  return harness === "codex" ? upstreamModel : benchmarkInferenceModelKey(provider, upstreamModel);
}

/** Match a sandbox-proxied URL against each provider's exact relay surface. */
export function benchmarkInferenceRelayTarget(
  url: string,
): { provider: BenchmarkInferenceProvider; endpoint: "bind" | "inference" } | undefined {
  for (const provider of providers) {
    if (url === provider.bindUrl) return { provider, endpoint: "bind" };
    if (url === provider.inferenceUrl) return { provider, endpoint: "inference" };
  }
  return undefined;
}
