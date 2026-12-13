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
  openAiForemanIssuanceSchema,
  readForemanProviderJson,
  unavailableForemanUsage as unavailableUsage,
  type ForemanProviderOutcome as ProviderOutcome,
  type ForemanReadOnlyInference,
  type ForemanReadOnlyPermit,
} from "./foreman-issuance";
import { isForemanModel } from "./foreman-provider-route";
import type { ForemanInferenceProvider, ForemanUsage } from "./foreman-runtime";

const responsesUrl = "https://api.openai.com/v1/responses";
const responseMaxBytes = 128 * 1024;
const inferenceMaxMs = 30_000;
const minOutputTokens = 16;
const maxStandardInputTokens = 272_000;
const nanoDollarsPerDollar = 1_000_000_000;
const encoder = new TextEncoder();
const platformApiKey = /^sk-(?:(?:proj|svcacct)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20,})$/;

const miniRate = { snapshot: "gpt-5.4-mini-2026-03-17", input: 750, output: 4500 };
const flagshipRate = { snapshot: "gpt-5.5-2026-04-23", input: 5000, output: 30_000 };
const astraRate = { snapshot: "gpt-6.3-astra-2026-12-11", input: 8000, output: 40_000 };
const modelRates = new Map([
  ["gpt-5.4-mini", miniRate],
  [miniRate.snapshot, miniRate],
  ["gpt-5.5", flagshipRate],
  [flagshipRate.snapshot, flagshipRate],
  ["gpt-6.3-astra", astraRate],
  [astraRate.snapshot, astraRate],
]);

const responseEnvelope = z.object({
  object: z.literal("response"),
  id: z.string().regex(/^resp_[A-Za-z0-9_-]{1,155}$/),
  model: z.string(),
  status: z.string(),
  output: z.unknown().optional(),
  usage: z.unknown().optional(),
});

const responseOutput = z
  .array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("reasoning") }),
      z.object({
        type: z.literal("message"),
        role: z.literal("assistant"),
        status: z.literal("completed"),
        content: z.tuple([z.object({ type: z.literal("output_text"), text: z.string().min(1) })]),
      }),
    ]),
  )
  .max(16);

const tokenCount = z.number().int().safe().nonnegative();
const inputTokenReceipt = z.object({
  object: z.literal("response.input_tokens"),
  input_tokens: tokenCount.positive(),
});
const usageFields = z.object({
  input_tokens: z.unknown(),
  output_tokens: z.unknown(),
  total_tokens: z.unknown(),
});

function readUsage(value: unknown, rate: typeof miniRate): ForemanUsage {
  const parsed = usageFields.safeParse(value);
  if (!parsed.success) return { ...unavailableUsage };

  const inputTokens = tokenCount.safeParse(parsed.data.input_tokens).data ?? null;
  const outputTokens = tokenCount.safeParse(parsed.data.output_tokens).data ?? null;
  const totalTokens = tokenCount.safeParse(parsed.data.total_tokens).data ?? null;
  if (
    inputTokens !== null &&
    outputTokens !== null &&
    totalTokens !== null &&
    inputTokens + outputTokens !== totalTokens
  ) {
    return { ...unavailableUsage };
  }
  const nanoDollars =
    inputTokens === null || outputTokens === null
      ? null
      : inputTokens * rate.input + outputTokens * rate.output;
  return {
    inputTokens,
    outputTokens,
    costUsd:
      nanoDollars !== null && Number.isSafeInteger(nanoDollars)
        ? nanoDollars / nanoDollarsPerDollar
        : null,
  };
}

function readOutcome(
  data: unknown,
  rate: typeof miniRate,
  limits: { input: number; output: number },
  secrets: AgentOutputSafety,
): ProviderOutcome {
  const parsed = responseEnvelope.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.model !== rate.snapshot ||
    secrets.redact(parsed.data.id) !== parsed.data.id
  )
    return blocked();

  const { id, output, status } = parsed.data;
  const usage = readUsage(parsed.data.usage, rate);
  if ((usage.inputTokens ?? 0) > limits.input || (usage.outputTokens ?? 0) > limits.output)
    return blocked("budget_exhausted", usage, id);
  if (usage.inputTokens === null || usage.outputTokens === null)
    return blocked("provider_unavailable", usage, id);
  if (status !== "completed") return blocked("provider_unavailable", usage, id);
  const items = responseOutput.safeParse(output);
  if (!items.success) return blocked("provider_unavailable", usage, id);
  const messages = items.data.filter((item) => item.type === "message");
  if (messages.length !== 1) return blocked("provider_unavailable", usage, id);

  const { text } = messages[0].content[0];
  const plan = parseFactoryDefinitionJson(text);
  if (!plan.ok || secrets.redact(text) !== text) return blocked("provider_unavailable", usage, id);
  const decodedPlan = JSON.stringify(plan.value);
  if (
    secrets.redact(decodedPlan) !== decodedPlan ||
    redactRunSensitiveText(decodedPlan) !== decodedPlan
  )
    return blocked("provider_unavailable", usage, id);

  return { status: "completed", output: text, usage, providerReceiptId: id };
}

/** Bind one provider invocation to the fresh ticket returned by the service-only begin RPC. */
export function createOpenAiForemanProvider({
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
  const parsed = openAiForemanIssuanceSchema.safeParse(issued);
  if (
    !parsed.success ||
    !modelRates.has(parsed.data.model) ||
    !isForemanModel("codex", parsed.data.model)
  )
    return async () => blocked();
  return bindIssuedForemanTicket(
    parsed.data,
    pin,
    createOpenAiReadOnlyInference({ permit: parsed.data, fetcher, decrypt }),
  );
}

/** Send one tool-free inference bounded by the captured token, spend, and deadline permit. */
export function createOpenAiReadOnlyInference({
  permit,
  fetcher = fetch,
  decrypt = decryptSecretValue,
}: {
  permit: ForemanReadOnlyPermit;
  fetcher?: typeof fetch;
  decrypt?: (ciphertext: string) => string;
}): ForemanReadOnlyInference {
  const rate = modelRates.get(permit.model);
  let used = false;
  return async (request) => {
    const [system, user] = request.messages;
    if (
      !rate ||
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

    const input = {
      model: rate.snapshot,
      input: [
        { role: system.role, content: system.content },
        { role: user.role, content: user.content },
      ],
      text: { format: { type: "json_object" } },
      tool_choice: "none",
      tools: [],
      parallel_tool_calls: false,
      truncation: "disabled",
    };
    const countBody = JSON.stringify(input);
    if (encoder.encode(countBody).byteLength > permit.maxInputBytes) return blocked();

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
        if (apiKey.length > 4096 || !platformApiKey.test(apiKey)) return blocked();
        const secrets = new AgentOutputSafety([apiKey, permit.encryptedCredential]);
        if (secrets.redact(countBody) !== countBody) return blocked();

        const post = async (url: string, body: string, signal: AbortSignal) =>
          readForemanProviderJson(
            await fetchRefusingRedirects(
              url,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${apiKey}`,
                  "Content-Type": "application/json",
                  Accept: "application/json",
                },
                body,
                signal,
                cache: "no-store",
              },
              fetcher,
            ),
            signal,
            responseMaxBytes,
          );
        const count = inputTokenReceipt.safeParse(
          await post(`${responsesUrl}/input_tokens`, countBody, preflightSignal),
        );
        if (preflightSignal.aborted) return blocked("timeout");
        if (!count.success) return blocked();
        const inputTokens = count.data.input_tokens;
        const spendRemaining =
          Math.floor(permit.reservedCostUsd * nanoDollarsPerDollar) - inputTokens * rate.input;
        const outputTokens = Math.min(
          request.maxOutputTokens,
          permit.reservedTokens - inputTokens,
          Math.floor(spendRemaining / rate.output),
        );
        if (inputTokens > maxStandardInputTokens || outputTokens < minOutputTokens)
          return blocked("budget_exhausted");

        const body = JSON.stringify({
          ...input,
          max_output_tokens: outputTokens,
          stream: false,
          store: false,
          service_tier: "default",
        });
        if (encoder.encode(body).byteLength > permit.maxInputBytes) return blocked();
        startedInference = true;
        const outcome = await post(responsesUrl, body, signal);
        return signal.aborted
          ? blocked("timeout")
          : readOutcome(outcome, rate, { input: inputTokens, output: outputTokens }, secrets);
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
