import "server-only";

import { z } from "zod";

import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";
import { AgentOutputSafety } from "@/lib/agent-runner/safety";
import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import { fetchRefusingRedirects } from "@/lib/http/refuse-redirects";
import { decryptSecretValue } from "@/lib/secrets/crypto";

import type { WorkflowOccurrencePin } from "./deterministic-command";
import {
  bindIssuedForemanTicket,
  blockedForeman as blocked,
  openRouterForemanIssuanceSchema,
  readForemanProviderJson,
  unavailableForemanUsage as unavailableUsage,
  type ForemanProviderOutcome as ProviderOutcome,
  type ForemanReadOnlyInference,
  type ForemanReadOnlyPermit,
} from "./foreman-issuance";
import { isForemanModel, openRouterForemanModelId } from "./foreman-provider-route";
import type { ForemanInferenceProvider, ForemanUsage } from "./foreman-runtime";

const apiBase = "https://openrouter.ai/api/v1";
const responseMaxBytes = 128 * 1024;
const pricingMaxBytes = 256 * 1024;
const inferenceMaxMs = 30_000;
const minOutputTokens = 16;
const nanoDollarsPerDollar = 1_000_000_000;
// OpenRouter has no token-count endpoint. Byte-level tokenizers never emit more
// tokens than UTF-8 bytes, so each message's content bytes plus a per-message
// role allowance and a chat-template allowance bound the prompt before any
// paid request.
const messageFramingTokens = 16;
const chatTemplateTokens = 256;
const encoder = new TextEncoder();
const openRouterApiKey = /^sk-or-v[0-9]+-[A-Za-z0-9]{16,}$/;

// USD per token (or per request) as OpenRouter publishes it: a plain decimal string.
const price = z.string().regex(/^\d{1,9}(?:\.\d{1,24})?$/);
const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._:~/-]{0,199}$/i)
  .optional()
  .catch(undefined);
const endpointsEnvelope = z.object({
  data: z.object({
    // OpenRouter may answer with the model's canonical (often dated) slug.
    id: slug,
    canonical_slug: slug,
    endpoints: z
      .array(
        z.object({
          pricing: z.object({
            prompt: price,
            completion: price,
            request: price.optional(),
            internal_reasoning: price.optional(),
          }),
          supported_parameters: z.array(z.string().max(80)).max(256).optional(),
        }),
      )
      .min(1)
      .max(128),
  }),
});

const completionEnvelope = z.object({
  id: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  model: z.string(),
  choices: z.unknown(),
  usage: z.unknown().optional(),
});
const completionChoices = z.tuple([
  z.object({
    finish_reason: z.literal("stop"),
    message: z.object({
      role: z.literal("assistant"),
      content: z.string().min(1),
      refusal: z.null().optional(),
      tool_calls: z.tuple([]).nullable().optional(),
      function_call: z.null().optional(),
    }),
  }),
]);
const tokenCount = z.number().int().safe().nonnegative();
const usageFields = z.object({
  prompt_tokens: z.unknown(),
  completion_tokens: z.unknown(),
  total_tokens: z.unknown(),
  cost: z.unknown().optional(),
});

type Pricing = {
  models: ReadonlySet<string>;
  promptNano: number;
  outputNano: number;
  requestNano: number;
  jsonMode: boolean;
  maxPrice: { prompt: number; completion: number };
};

/**
 * Convert a published USD-per-token decimal to OpenRouter's USD-per-million
 * `max_price` unit, rounding up at twelve significant digits. The cap is never
 * below the published price, so the endpoint it was read from stays eligible.
 */
function perMillionCeiling(usdPerToken: string) {
  const [whole, fraction = ""] = usdPerToken.split(".");
  let mantissa = BigInt(whole + fraction);
  let scale = fraction.length - 6; // value = mantissa × 10^-scale
  const extra = mantissa.toString().length - 12;
  if (extra > 0) {
    const unit = BigInt(10) ** BigInt(extra);
    mantissa = (mantissa + unit - BigInt(1)) / unit;
    scale -= extra;
  }
  return Number(`${mantissa}e${-scale}`);
}

/**
 * The worst price any eligible endpoint charges; routing is then capped at it.
 * Only endpoints that list `max_tokens` are eligible: OpenRouter silently drops
 * a parameter an endpoint does not support unless `require_parameters` is set,
 * and without it the per-attempt output cap would not bind the provider.
 */
function readPricing(data: unknown): Pricing | null {
  const parsed = endpointsEnvelope.safeParse(data);
  if (!parsed.success) return null;
  const capped = parsed.data.data.endpoints.filter(({ supported_parameters }) =>
    supported_parameters?.includes("max_tokens"),
  );
  if (capped.length === 0) return null;
  const structured = capped.filter(({ supported_parameters }) =>
    supported_parameters?.includes("response_format"),
  );
  const jsonMode = structured.length > 0;
  const eligible = jsonMode ? structured : capped;
  const highest = (read: (pricing: (typeof eligible)[number]["pricing"]) => string) =>
    eligible
      .map(({ pricing }) => read(pricing))
      .reduce((top, next) => (Number(next) > Number(top) ? next : top));
  const prompt = highest(({ prompt }) => prompt);
  const completion = highest(({ completion }) => completion);
  const reasoning = Number(highest(({ internal_reasoning }) => internal_reasoning ?? "0"));
  const request = Number(highest(({ request }) => request ?? "0"));
  if (![Number(prompt), Number(completion), reasoning, request].every(Number.isFinite)) return null;
  const { id, canonical_slug } = parsed.data.data;
  return {
    models: new Set([id, canonical_slug].filter((model) => model !== undefined)),
    promptNano: Number(prompt) * nanoDollarsPerDollar,
    outputNano: Math.max(Number(completion), reasoning) * nanoDollarsPerDollar,
    requestNano: request * nanoDollarsPerDollar,
    jsonMode,
    maxPrice: { prompt: perMillionCeiling(prompt), completion: perMillionCeiling(completion) },
  };
}

function readUsage(value: unknown): ForemanUsage {
  const parsed = usageFields.safeParse(value);
  if (!parsed.success) return { ...unavailableUsage };

  const inputTokens = tokenCount.safeParse(parsed.data.prompt_tokens).data ?? null;
  const outputTokens = tokenCount.safeParse(parsed.data.completion_tokens).data ?? null;
  const totalTokens = tokenCount.safeParse(parsed.data.total_tokens).data ?? null;
  if (
    inputTokens !== null &&
    outputTokens !== null &&
    totalTokens !== null &&
    inputTokens + outputTokens !== totalTokens
  ) {
    return { ...unavailableUsage };
  }
  // OpenRouter reports the charged amount in USD credits. Without it the cost
  // stays unavailable and the root budget keeps the full reserve.
  const cost = z.number().finite().nonnegative().safeParse(parsed.data.cost).data ?? null;
  return { inputTokens, outputTokens, costUsd: cost };
}

/** Without JSON mode a model may wrap its answer in one Markdown code fence. */
function unfenced(text: string) {
  return /^\s*```[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/.exec(text)?.[1] ?? text;
}

function readOutcome(
  data: unknown,
  models: ReadonlySet<string>,
  limits: { input: number; output: number },
  secrets: AgentOutputSafety,
): ProviderOutcome {
  const parsed = completionEnvelope.safeParse(data);
  if (!parsed.success || secrets.redact(parsed.data.id) !== parsed.data.id) return blocked();

  // A paid answer keeps its usage and receipt even when it is refused below.
  const { id, choices } = parsed.data;
  const usage = readUsage(parsed.data.usage);
  if ((usage.inputTokens ?? 0) > limits.input || (usage.outputTokens ?? 0) > limits.output)
    return blocked("budget_exhausted", usage, id);
  if (usage.inputTokens === null || usage.outputTokens === null || !models.has(parsed.data.model))
    return blocked("provider_unavailable", usage, id);
  const message = completionChoices.safeParse(choices);
  if (!message.success) return blocked("provider_unavailable", usage, id);

  const raw = message.data[0].message.content;
  const text = unfenced(raw);
  const plan = parseFactoryDefinitionJson(text);
  if (!plan.ok || secrets.redact(raw) !== raw) return blocked("provider_unavailable", usage, id);
  const decodedPlan = JSON.stringify(plan.value);
  if (
    secrets.redact(decodedPlan) !== decodedPlan ||
    redactRunSensitiveText(decodedPlan) !== decodedPlan
  )
    return blocked("provider_unavailable", usage, id);

  return { status: "completed", output: text, usage, providerReceiptId: id };
}

/** Bind one OpenRouter invocation to the fresh ticket returned by the service-only begin RPC. */
export function createOpenRouterForemanProvider({
  issued,
  pin,
  fetcher = fetch,
  decrypt = decryptSecretValue,
}: {
  issued: unknown;
  pin: WorkflowOccurrencePin;
  fetcher?: typeof fetch;
  decrypt?: (ciphertext: string) => string;
}): ForemanInferenceProvider {
  const parsed = openRouterForemanIssuanceSchema.safeParse(issued);
  if (!parsed.success || !isForemanModel("opencode", parsed.data.model))
    return async () => blocked();
  return bindIssuedForemanTicket(
    parsed.data,
    pin,
    createOpenRouterReadOnlyInference({ permit: parsed.data, fetcher, decrypt }),
  );
}

/**
 * Send one tool-free chat completion through OpenRouter with the profile's own
 * model and bound key. Output is capped against the reserve at the highest
 * published endpoint price, and `max_price` keeps routing at or below it.
 */
export function createOpenRouterReadOnlyInference({
  permit,
  fetcher = fetch,
  decrypt = decryptSecretValue,
}: {
  permit: ForemanReadOnlyPermit;
  fetcher?: typeof fetch;
  decrypt?: (ciphertext: string) => string;
}): ForemanReadOnlyInference {
  const modelId = openRouterForemanModelId(permit.model);
  let used = false;
  return async (request) => {
    const [system, user] = request.messages;
    if (
      !modelId ||
      used ||
      request.messages.length !== 2 ||
      system?.role !== "system" ||
      user?.role !== "user" ||
      !Number.isSafeInteger(request.maxOutputTokens) ||
      request.maxOutputTokens <= 0 ||
      request.maxOutputTokens > permit.maxOutputTokens ||
      request.maxOutputTokens > permit.reservedTokens
    )
      return blocked();
    const remainingMs = Date.parse(permit.deadlineAt) - Date.now();
    if (remainingMs <= 0 || request.signal.aborted) return blocked("timeout");

    const messages = [
      { role: system.role, content: system.content },
      { role: user.role, content: user.content },
    ];
    if (encoder.encode(JSON.stringify(messages)).byteLength > permit.maxInputBytes)
      return blocked();
    const inputTokens =
      messages.reduce(
        (total, { content }) => total + encoder.encode(content).byteLength + messageFramingTokens,
        0,
      ) + chatTemplateTokens;

    used = true;
    const signal = AbortSignal.timeout(Math.min(remainingMs, inferenceMaxMs));
    const preflightSignal = AbortSignal.any([request.signal, signal]);
    let startedInference = false;
    let cancel = () => {};
    const canceled = new Promise<ProviderOutcome>((resolve) => {
      cancel = () => {
        if (signal.aborted || !startedInference) resolve(blocked("timeout"));
      };
      signal.addEventListener("abort", cancel, { once: true });
      request.signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      const send = async () => {
        if (preflightSignal.aborted) return blocked("timeout");
        const apiKey = decrypt(permit.encryptedCredential);
        if (apiKey.length > 4096 || !openRouterApiKey.test(apiKey)) return blocked();
        const secrets = new AgentOutputSafety([apiKey, permit.encryptedCredential]);
        const messagesJson = JSON.stringify(messages);
        if (secrets.redact(messagesJson) !== messagesJson) return blocked();

        const read = async (url: string, init: RequestInit, signal: AbortSignal, max: number) =>
          readForemanProviderJson(
            await fetchRefusingRedirects(url, { ...init, signal, cache: "no-store" }, fetcher),
            signal,
            max,
          );
        // OpenRouter requires the key on the endpoint list too; unauthenticated
        // reads may list no endpoints. Both requests go to the same origin.
        const pricing = readPricing(
          await read(
            `${apiBase}/models/${modelId}/endpoints`,
            {
              method: "GET",
              headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
            },
            preflightSignal,
            pricingMaxBytes,
          ),
        );
        if (preflightSignal.aborted) return blocked("timeout");
        if (!pricing) return blocked();
        const spendRemaining =
          Math.floor(permit.reservedCostUsd * nanoDollarsPerDollar) -
          pricing.requestNano -
          inputTokens * pricing.promptNano;
        const outputTokens = Math.min(
          request.maxOutputTokens,
          permit.reservedTokens - inputTokens,
          pricing.outputNano > 0
            ? Math.floor(spendRemaining / pricing.outputNano)
            : Number.MAX_SAFE_INTEGER,
        );
        if (spendRemaining < 0 || outputTokens < minOutputTokens)
          return blocked("budget_exhausted");

        const body = JSON.stringify({
          model: modelId,
          messages,
          max_tokens: outputTokens,
          ...(pricing.jsonMode ? { response_format: { type: "json_object" } } : {}),
          stream: false,
          usage: { include: true },
          provider: {
            // Route only to endpoints that honour every parameter, `max_tokens` included.
            require_parameters: true,
            data_collection: "deny",
            max_price: pricing.maxPrice,
          },
        });
        if (encoder.encode(body).byteLength > permit.maxInputBytes) return blocked();
        startedInference = true;
        const outcome = await read(
          `${apiBase}/chat/completions`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body,
          },
          signal,
          responseMaxBytes,
        );
        return signal.aborted
          ? blocked("timeout")
          : readOutcome(
              outcome,
              new Set([modelId, ...pricing.models]),
              { input: inputTokens, output: outputTokens },
              secrets,
            );
      };
      return await Promise.race([send(), canceled]);
    } catch {
      return blocked(preflightSignal.aborted ? "timeout" : "provider_unavailable");
    } finally {
      signal.removeEventListener("abort", cancel);
      request.signal.removeEventListener("abort", cancel);
    }
  };
}
