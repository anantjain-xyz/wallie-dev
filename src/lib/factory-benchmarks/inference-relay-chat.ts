import "server-only";

import { z } from "zod";

import type { BenchmarkInferenceObservedIdentity } from "./inference-identity";
import type { BenchmarkInferenceProvider } from "./inference-providers";
import {
  acceptedIdentity,
  localSchema,
  observedSettlement,
  responseFrameData,
  type InferenceScope,
  type Settlement,
} from "./inference-relay-scope";

// The `openai-chat-completions` wire protocol, as OpenCode's bundled
// @ai-sdk/openai-compatible package speaks it to OpenRouter. The request
// schema lists exactly the fields that package and OpenCode send, plus the
// documented sampling and reasoning controls; every object is strict, so a
// field that could change routing or reach another system (OpenRouter's
// `models`, `provider`, `route`, `plugins`, `transforms`, web search) is
// refused before anything is sent upstream.
const model = z.string().max(200);
const name = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const text = z.string();
const itemId = z.string().max(256);
const cacheControl = z.strictObject({
  type: z.literal("ephemeral"),
  ttl: z.string().max(16).optional(),
});
const textPart = z.strictObject({
  type: z.literal("text"),
  text,
  cache_control: cacheControl.optional(),
});
const content = z.union([text, z.array(textPart).max(256)]);
const toolCall = z.strictObject({
  id: itemId,
  type: z.literal("function"),
  function: z.strictObject({ name, arguments: text }),
});
const reasoningDetail = z.strictObject({
  type: z.enum(["reasoning.text", "reasoning.summary", "reasoning.encrypted"]),
  text: text.nullable().optional(),
  summary: text.optional(),
  data: text.optional(),
  signature: text.nullable().optional(),
  format: z.string().max(64).nullable().optional(),
  index: z.number().int().nonnegative().optional(),
  id: itemId.nullable().optional(),
});
const message = z.discriminatedUnion("role", [
  z.strictObject({
    role: z.literal("system"),
    content,
    cache_control: cacheControl.optional(),
  }),
  z.strictObject({ role: z.literal("user"), content, cache_control: cacheControl.optional() }),
  z.strictObject({
    role: z.literal("assistant"),
    content: content.nullable().optional(),
    tool_calls: z.array(toolCall).max(128).optional(),
    // Reasoning a model returned, sent back on the next turn.
    reasoning_content: text.optional(),
    reasoning: text.nullable().optional(),
    reasoning_details: z.array(reasoningDetail).max(256).optional(),
    cache_control: cacheControl.optional(),
  }),
  z.strictObject({
    role: z.literal("tool"),
    tool_call_id: itemId,
    content,
    cache_control: cacheControl.optional(),
  }),
]);
const effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]);
const tokenLimit = z.number().int().positive().safe();

export const chatCompletionsRequestSchema = z.strictObject({
  model,
  messages: z.array(message).min(1),
  tools: z
    .array(
      z.strictObject({
        type: z.literal("function"),
        function: z.strictObject({
          name,
          description: text.optional(),
          parameters: localSchema.optional(),
          strict: z.boolean().optional(),
        }),
      }),
    )
    .max(128)
    .optional(),
  tool_choice: z
    .union([
      z.enum(["none", "auto", "required"]),
      z.strictObject({ type: z.literal("function"), function: z.strictObject({ name }) }),
    ])
    .optional(),
  parallel_tool_calls: z.boolean().optional(),
  max_tokens: tokenLimit.optional(),
  max_completion_tokens: tokenLimit.optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  stream: z.boolean().optional(),
  stream_options: z.strictObject({ include_usage: z.boolean().optional() }).optional(),
  prompt_cache_key: z.string().max(256).optional(),
  reasoning: z
    .strictObject({
      enabled: z.boolean().optional(),
      effort: effort.optional(),
      max_tokens: tokenLimit.optional(),
      exclude: z.boolean().optional(),
    })
    .optional(),
  reasoning_effort: effort.optional(),
  usage: z.strictObject({ include: z.boolean() }).optional(),
});

// Responses and chunks pass their other fields through, so the provider's
// identity source and usage paths can read them.
const choiceSchema = z
  .object({ finish_reason: z.string().max(64).nullable().optional() })
  .passthrough();
const chatResponseSchema = z
  .object({
    model: z.string().min(1).max(200),
    choices: z.array(choiceSchema).max(16),
    usage: z.unknown().optional(),
    error: z.unknown().optional(),
  })
  .passthrough();
type ChatResponse = z.infer<typeof chatResponseSchema>;

// Finish reasons of a complete answer. `length` and `content_filter` end an
// incomplete one, like an incomplete Responses response, and settle as failed.
const completeFinishReasons = new Set(["stop", "tool_calls"]);

function hasError(response: ChatResponse) {
  return (
    response.error !== undefined ||
    response.choices.some((choice) => choice.finish_reason === "error")
  );
}

// OpenRouter can answer HTTP 200 with only an `error` object, in place of a
// completion or of a chunk. That is a provider failure, not a malformed body.
const errorEnvelopeSchema = z
  .object({ error: z.unknown() })
  .passthrough()
  .refine(({ error }) => error != null);

function readChatResponse(data: string) {
  const body: unknown = JSON.parse(data);
  const parsed = chatResponseSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  if (errorEnvelopeSchema.safeParse(body).success) return undefined;
  throw parsed.error;
}

/** A failed settlement that keeps the identity the stream already reported. */
function failedSettlement(identity: BenchmarkInferenceObservedIdentity | undefined) {
  return {
    status: "failed",
    ...(identity
      ? {
          observedModel: identity.model,
          ...(identity.fingerprint ? { observedFingerprint: identity.fingerprint } : {}),
        }
      : {}),
  } satisfies Settlement;
}

/**
 * A non-streamed completion, and whether it is complete. A bare error
 * envelope reads as an incomplete response without identity, which the relay
 * settles as failed. Throws when malformed.
 */
export function readChatCompletionsOutcome(data: string) {
  const response = readChatResponse(data);
  if (!response) return { response: {}, completed: false };
  return {
    response,
    completed:
      !hasError(response) &&
      response.choices.length > 0 &&
      response.choices.every((choice) => completeFinishReasons.has(choice.finish_reason ?? "")),
  };
}

function sameIdentity(
  first: BenchmarkInferenceObservedIdentity,
  next: BenchmarkInferenceObservedIdentity,
) {
  return first.model === next.model && first.fingerprint === next.fingerprint;
}

/**
 * Forward verified chunks as they arrive. Every chunk must report the same
 * accepted identity. The usage chunk comes last, so the request settles when
 * `[DONE]` arrives, before that terminator is forwarded.
 */
export function relayChatCompletionsStream(
  upstream: ReadableStream<Uint8Array>,
  runtime: InferenceScope,
  provider: BenchmarkInferenceProvider,
  expectedModel: string,
) {
  const frames = responseFrameData(upstream, runtime.signal);
  const encoder = new TextEncoder();
  let identity: BenchmarkInferenceObservedIdentity | undefined;
  let finishReason: string | undefined;
  let last: ChatResponse | undefined;
  let usageChunk: ChatResponse | undefined;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await frames.next();
        if (next.done) throw new Error("Missing terminal benchmark inference event.");
        const data = next.value;
        if (data === "[DONE]") {
          const settled = usageChunk ?? last;
          if (!identity || !settled || finishReason === undefined)
            throw new Error("Benchmark inference ended without an answer.");
          if (!completeFinishReasons.has(finishReason)) {
            await runtime.settle(observedSettlement(provider, expectedModel, "failed", settled));
            throw new Error("Benchmark inference was incomplete.");
          }
          if (
            !(await runtime.settle(
              observedSettlement(provider, expectedModel, "completed", settled),
            )) ||
            runtime.signal.aborted
          )
            throw new Error("Benchmark inference could not be settled.");
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          await frames.return(undefined);
          return;
        }
        const chunk = readChatResponse(data);
        if (!chunk) {
          await runtime.settle(failedSettlement(identity));
          throw new Error("Benchmark inference failed.");
        }
        const accepted = acceptedIdentity(provider, expectedModel, chunk);
        if (!accepted || (identity && !sameIdentity(identity, accepted))) {
          // The model already forwarded stays on the request and the other
          // one is recorded beside it, so the trial's identity is mixed
          // whatever a retry reports.
          await runtime.settle(failedSettlement(identity));
          if (identity && accepted && accepted.model !== identity.model)
            await runtime.conflict(accepted.model);
          throw new Error("Unexpected benchmark inference model.");
        }
        identity ??= accepted;
        runtime.observe(accepted);
        if (hasError(chunk)) {
          await runtime.settle(observedSettlement(provider, expectedModel, "failed", chunk));
          throw new Error("Benchmark inference failed.");
        }
        // The usage chunk repeats the finish reason. An incomplete one stays:
        // a later chunk cannot turn a cut-off answer into a complete one.
        for (const choice of chunk.choices)
          if (
            choice.finish_reason &&
            (finishReason === undefined || completeFinishReasons.has(finishReason))
          )
            finishReason = choice.finish_reason;
        last = chunk;
        if (chunk.usage != null) usageChunk = chunk;
        // Forward verified chunk data only; upstream comments and fields
        // outside `data` stay behind.
        controller.enqueue(encoder.encode("data: " + data.split("\n").join("\ndata: ") + "\n\n"));
      } catch {
        await runtime.settle({ status: "unavailable" });
        await frames.return(undefined).catch(() => undefined);
        controller.error(new Error("Benchmark inference stream did not complete."));
      }
    },
    async cancel() {
      runtime.abort.abort();
      await runtime.settle({ status: "unavailable" });
      await frames.return(undefined).catch(() => undefined);
    },
  });
}
