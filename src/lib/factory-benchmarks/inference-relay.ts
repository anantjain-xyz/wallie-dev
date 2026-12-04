import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { decryptSecretValue } from "@/lib/secrets/crypto";

import {
  benchmarkInferenceRelayTarget,
  UNSCOPED_BENCHMARK_INFERENCE_PROVIDER_ID,
  type BenchmarkInferenceProvider,
  type BenchmarkInferenceProviderId,
} from "./inference-providers";
import {
  chatCompletionsRequestSchema,
  readChatCompletionsOutcome,
  relayChatCompletionsStream,
} from "./inference-relay-chat";
import {
  acceptedIdentity,
  localSchema,
  observedSettlement,
  responseFrameData,
  responseText,
  rpcTimeoutMs,
  startInferenceScope,
  type BenchmarkInferenceRelayStore,
  type Identity,
  type InferenceScope,
} from "./inference-relay-scope";

export type { BenchmarkInferenceRelayStore } from "./inference-relay-scope";

// This module implements the `openai-responses` wire protocol and dispatches
// `openai-chat-completions` to inference-relay-chat.ts. Provider facts (URLs,
// auth header, model ids, observed model identity and pinning, usage fields)
// come from the inference provider registry.
const maxRequestBytes = 1024 * 1024;
// The provider's model id pattern is checked once the target is known.
const model = z.string().max(200);
const name = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const text = z.string();
const itemId = z.string().max(256);
const nonceSchema = z.strictObject({ nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

const textContent = z.union([
  z.strictObject({ type: z.literal("input_text"), text }),
  z.strictObject({
    type: z.literal("output_text"),
    text,
    annotations: z.array(z.never()).optional(),
    logprobs: z.array(z.never()).nullable().optional(),
  }),
  z.strictObject({ type: z.literal("refusal"), refusal: text }),
]);
const message = z.strictObject({
  type: z.literal("message").optional(),
  id: itemId.optional(),
  status: z.enum(["in_progress", "completed", "incomplete"]).optional(),
  role: z.enum(["user", "assistant", "system", "developer"]),
  content: z.union([text, z.array(textContent)]),
});
const callFields = {
  id: itemId.optional(),
  call_id: itemId,
  status: z.enum(["in_progress", "completed", "incomplete"]).optional(),
};
const toolOutput = z.union([
  text,
  z.array(z.strictObject({ type: z.literal("input_text"), text })),
]);
const inputItem = z.union([
  message,
  z.strictObject({ ...callFields, type: z.literal("function_call"), name, arguments: text }),
  z.strictObject({ ...callFields, type: z.literal("function_call_output"), output: toolOutput }),
  z.strictObject({ ...callFields, type: z.literal("custom_tool_call"), name, input: text }),
  z.strictObject({ ...callFields, type: z.literal("custom_tool_call_output"), output: toolOutput }),
  z.strictObject({
    type: z.literal("reasoning"),
    id: itemId.optional(),
    status: callFields.status,
    summary: z.array(z.strictObject({ type: z.literal("summary_text"), text })),
    content: z.array(z.strictObject({ type: z.literal("reasoning_text"), text })).optional(),
    encrypted_content: text.nullable().optional(),
  }),
]);

const localTool = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("function"),
    name,
    description: text.optional(),
    parameters: localSchema.nullable().optional(),
    strict: z.boolean().nullable().optional(),
  }),
  z.strictObject({
    type: z.literal("custom"),
    name,
    description: text.optional(),
    format: z
      .discriminatedUnion("type", [
        z.strictObject({ type: z.literal("text") }),
        z.strictObject({
          type: z.literal("grammar"),
          syntax: z.enum(["lark", "regex"]),
          definition: text,
        }),
      ])
      .optional(),
  }),
]);
const responseFormat = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text") }),
  z.strictObject({ type: z.literal("json_object") }),
  z.strictObject({
    type: z.literal("json_schema"),
    name,
    schema: localSchema,
    description: text.optional(),
    strict: z.boolean().nullable().optional(),
  }),
]);

const forwardedRequestSchema = z.object({
  model,
  input: z.union([text, z.array(inputItem)]),
  instructions: text.nullable().optional(),
  tools: z.array(localTool).max(128).optional(),
  tool_choice: z
    .union([
      z.enum(["none", "auto", "required"]),
      z.strictObject({ type: z.enum(["function", "custom"]), name }),
    ])
    .optional(),
  parallel_tool_calls: z.boolean().optional(),
  reasoning: z
    .strictObject({
      effort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]).optional(),
      summary: z.enum(["auto", "concise", "detailed"]).nullable().optional(),
    })
    .nullable()
    .optional(),
  include: z.array(z.literal("reasoning.encrypted_content")).max(1).optional(),
  text: z
    .strictObject({
      format: responseFormat.optional(),
      verbosity: z.enum(["low", "medium", "high"]).optional(),
    })
    .optional(),
  max_output_tokens: z.number().int().positive().safe().optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  stream: z.boolean().optional(),
});
const requestSchema = forwardedRequestSchema
  .extend({
    store: z.boolean().nullable().optional(),
    // These harmless SDK hints stay local to the relay.
    background: z.literal(false).nullable().optional(),
    prompt_cache_key: z.string().max(256).nullable().optional(),
    prompt_cache_options: z
      .strictObject({ ttl: z.string().max(40) })
      .nullable()
      .optional(),
    service_tier: z.enum(["auto", "default"]).nullable().optional(),
    stream_options: z
      .strictObject({ include_obfuscation: z.boolean().optional() })
      .nullable()
      .optional(),
    client_metadata: z.record(z.string().max(512)).nullable().optional(),
  })
  .strict()
  .transform((payload) => forwardedRequestSchema.parse(payload));

const permitSchema = z.object({
  requestId: z.string().uuid(),
  deadlineAt: z.string().datetime({ offset: true }),
  model,
  encryptedApiKey: z.string().min(1).max(8192),
  // The provider of the trial's pinned connection revision. The database
  // already refuses a revision of another provider than the trial runner's;
  // the relay also refuses one of another provider than the relay target's.
  // A database from before connections were provider-scoped omits it.
  providerId: z.string().max(64).optional(),
});
// Other response fields pass through so the provider's identity source can
// read them; validation is unchanged.
const responseSchema = z
  .object({
    model: z.string().min(1).max(200),
    status: z.string().optional(),
    usage: z.unknown().optional(),
  })
  .passthrough();
const eventSchema = z.object({
  type: z
    .string()
    .max(128)
    .regex(/^[a-z][a-z0-9_.]*$/),
  response: responseSchema.optional(),
});

function scope({ teamId, projectId, sandboxId }: Identity) {
  return { p_team_id: teamId, p_project_id: projectId, p_signed_sandbox_id: sandboxId };
}

export function createBenchmarkInferenceRelayStore(
  client: SupabaseClient,
): BenchmarkInferenceRelayStore {
  return {
    async bind(identity, nonceDigest, signal) {
      const { data, error } = await client
        .rpc("consume_factory_benchmark_live_sandbox_binding", {
          ...scope(identity),
          p_nonce_sha256: nonceDigest,
        })
        .abortSignal(signal);
      if (error) throw new Error("Benchmark binding failed.");
      return data === true;
    },
    async begin(identity, requestDigest, signal) {
      const { data, error } = await client
        .rpc("begin_factory_benchmark_inference_request", {
          ...scope(identity),
          p_request_digest: requestDigest,
        })
        .abortSignal(signal);
      if (error) throw new Error("Benchmark inference reservation failed.");
      return data;
    },
    async isOpen(requestId, signal) {
      const { data, error } = await client
        .rpc("is_factory_benchmark_inference_request_open", {
          p_request_id: requestId,
        })
        .abortSignal(signal);
      if (error) throw new Error("Benchmark inference authority is unavailable.");
      return data === true;
    },
    async finish(requestId, result, signal) {
      const { data, error } = await client
        .rpc("finish_factory_benchmark_inference_request", {
          p_request_id: requestId,
          p_status: result.status,
          ...(result.observedModel ? { p_observed_model: result.observedModel } : {}),
          ...(result.observedFingerprint
            ? { p_observed_fingerprint: result.observedFingerprint }
            : {}),
          ...(result.inputTokens !== undefined ? { p_input_tokens: result.inputTokens } : {}),
          ...(result.outputTokens !== undefined ? { p_output_tokens: result.outputTokens } : {}),
          ...(result.cachedInputTokens !== undefined
            ? { p_cached_input_tokens: result.cachedInputTokens }
            : {}),
          ...(result.reasoningOutputTokens !== undefined
            ? { p_reasoning_output_tokens: result.reasoningOutputTokens }
            : {}),
        })
        .abortSignal(signal);
      if (error) throw new Error("Benchmark inference settlement failed.");
      return data === true;
    },
    async recordModelConflict(requestId, model, signal) {
      const { data, error } = await client
        .rpc("record_factory_benchmark_inference_model_conflict", {
          p_request_id: requestId,
          p_model: model,
        })
        .abortSignal(signal);
      if (error) throw new Error("Benchmark inference model conflict was not recorded.");
      return data === true;
    },
  };
}

function isProviderModel(provider: BenchmarkInferenceProvider, value: string) {
  return provider.modelIdPattern.test(value);
}

function permitMatchesProvider(
  permit: z.infer<typeof permitSchema>,
  provider: BenchmarkInferenceProvider,
) {
  // An unscoped permit can only come from a database whose connections all
  // belong to the provider that predates scoping, whatever this relay targets.
  return (permit.providerId ?? UNSCOPED_BENCHMARK_INFERENCE_PROVIDER_ID) === provider.providerId;
}

function reply(status: number) {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

async function* responseFrames(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  for await (const data of responseFrameData(body, signal)) {
    if (data === "[DONE]") continue;
    const event = eventSchema.parse(JSON.parse(data));
    yield { data, event };
  }
}

function relayStream(
  upstream: ReadableStream<Uint8Array>,
  runtime: InferenceScope,
  provider: BenchmarkInferenceProvider,
  expectedModel: string,
) {
  const frames = responseFrames(upstream, runtime.signal);
  const encoder = new TextEncoder();
  let confirmedModel = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await frames.next();
        if (next.done) throw new Error("Missing terminal benchmark inference event.");
        const { data, event } = next.value;
        const response = event.response;
        const accepted = response && acceptedIdentity(provider, expectedModel, response);
        if (response && !accepted) {
          await runtime.settle({ status: "failed" });
          throw new Error("Unexpected benchmark inference model.");
        }
        if (accepted) runtime.observe(accepted);
        confirmedModel ||= Boolean(response);
        if (
          event.type === "response.failed" ||
          event.type === "response.incomplete" ||
          event.type === "error"
        ) {
          await runtime.settle(
            response
              ? observedSettlement(provider, expectedModel, "failed", response)
              : { status: "failed" },
          );
          throw new Error("Benchmark inference failed.");
        }
        if (!confirmedModel) throw new Error("Missing benchmark inference model.");
        const frame = encoder.encode(
          "event: " + event.type + "\ndata: " + data.split("\n").join("\ndata: ") + "\n\n",
        );
        if (event.type === "response.completed") {
          if (
            !response ||
            response.status !== "completed" ||
            !(await runtime.settle(
              observedSettlement(provider, expectedModel, "completed", response),
            )) ||
            runtime.signal.aborted
          )
            throw new Error("Benchmark inference could not be settled.");
          controller.enqueue(frame);
          controller.close();
          await frames.return(undefined);
          return;
        }
        // Preserve verified event data without forwarding upstream control fields.
        controller.enqueue(frame);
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

type ParsedRequest = { model: string; stream: boolean; upstreamBody: string };

/** What one wire protocol contributes to the shared relay flow. */
type WireProtocol = {
  parse: (body: unknown) => ParsedRequest | undefined;
  relayStream: (
    upstream: ReadableStream<Uint8Array>,
    runtime: InferenceScope,
    provider: BenchmarkInferenceProvider,
    expectedModel: string,
  ) => ReadableStream<Uint8Array>;
  /** A non-streamed response body, and whether it completed. Throws when malformed. */
  readOutcome: (data: string) => { response: { readonly usage?: unknown }; completed: boolean };
};

const responsesProtocol: WireProtocol = {
  parse(body) {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return undefined;
    return {
      model: parsed.data.model,
      stream: parsed.data.stream === true,
      upstreamBody: JSON.stringify({ ...parsed.data, store: false }),
    };
  },
  relayStream,
  readOutcome(data) {
    const response = responseSchema.parse(JSON.parse(data));
    return { response, completed: response.status === "completed" };
  },
};

const chatCompletionsProtocol: WireProtocol = {
  parse(body) {
    const parsed = chatCompletionsRequestSchema.safeParse(body);
    if (!parsed.success) return undefined;
    return {
      model: parsed.data.model,
      stream: parsed.data.stream === true,
      upstreamBody: JSON.stringify(parsed.data),
    };
  },
  relayStream: relayChatCompletionsStream,
  readOutcome: readChatCompletionsOutcome,
};

const wireProtocols: Record<BenchmarkInferenceProvider["wireProtocol"], WireProtocol> = {
  "openai-responses": responsesProtocol,
  "openai-chat-completions": chatCompletionsProtocol,
};

export async function relayBenchmarkInference(
  request: Request,
  identity: Identity,
  input: {
    store: BenchmarkInferenceRelayStore;
    /** The provider this route relays for; a URL of any other provider is refused. */
    providerId?: BenchmarkInferenceProviderId;
    signal?: AbortSignal;
    fetch?: typeof fetch;
    decrypt?: (encrypted: string) => string;
  },
) {
  const {
    store,
    signal = request.signal,
    fetch: send = fetch,
    decrypt = decryptSecretValue,
  } = input;
  const target = request.method === "POST" ? benchmarkInferenceRelayTarget(request.url) : undefined;
  if (
    !target ||
    (input.providerId !== undefined && target.provider.providerId !== input.providerId)
  )
    return reply(403);
  const { provider } = target;
  const protocol = wireProtocols[provider.wireProtocol];
  const isBinding = target.endpoint === "bind";
  const body = await readBoundedJsonBody(request, isBinding ? 256 : maxRequestBytes);
  if (!body.ok) {
    return reply(
      body.code === "request_too_large" ? 413 : body.code === "unsupported_media_type" ? 415 : 400,
    );
  }

  if (isBinding) {
    const parsed = nonceSchema.safeParse(body.body);
    if (!parsed.success) return reply(400);
    try {
      const bound = await store.bind(
        identity,
        sha256(parsed.data.nonce),
        AbortSignal.any([signal, AbortSignal.timeout(rpcTimeoutMs)]),
      );
      return reply(bound ? 204 : 403);
    } catch {
      return reply(503);
    }
  }

  const forwarded = protocol.parse(body.body);
  if (!forwarded || !isProviderModel(provider, forwarded.model)) return reply(400);
  const { upstreamBody } = forwarded;
  let permit: z.infer<typeof permitSchema>;
  try {
    const permission = await store.begin(
      identity,
      sha256(upstreamBody),
      AbortSignal.any([signal, AbortSignal.timeout(rpcTimeoutMs)]),
    );
    if (permission === null) return reply(403);
    permit = permitSchema.parse(permission);
    if (!isProviderModel(provider, permit.model))
      throw new Error("Benchmark inference permit model is invalid.");
  } catch {
    return reply(503);
  }

  const runtime = startInferenceScope(store, provider, permit, signal);
  // A pinned connection of another provider is refused like a missing one;
  // nothing was sent upstream, so the reserved request settles as failed.
  if (forwarded.model !== permit.model || !permitMatchesProvider(permit, provider)) {
    await runtime.settle({ status: "failed" });
    return reply(403);
  }

  try {
    runtime.signal.throwIfAborted();
    const upstream = await send(provider.inferenceUrl, {
      method: "POST",
      headers: {
        [provider.authHeader.name]:
          provider.authHeader.scheme + " " + decrypt(permit.encryptedApiKey),
        "Content-Type": "application/json",
        Accept: forwarded.stream ? "text/event-stream" : "application/json",
      },
      body: upstreamBody,
      redirect: "error",
      cache: "no-store",
      signal: runtime.signal,
    });
    if (!upstream.ok) {
      void upstream.body?.cancel().catch(() => undefined);
      await runtime.settle({ status: "failed" });
      return reply(502);
    }
    const contentType = upstream.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    const expectedContent = forwarded.stream ? "text/event-stream" : "application/json";
    if (!upstream.body || contentType !== expectedContent) {
      void upstream.body?.cancel().catch(() => undefined);
      await runtime.settle({ status: "unavailable" });
      return reply(502);
    }
    const headers = { "Content-Type": expectedContent, "Cache-Control": "no-store" };
    if (forwarded.stream)
      return new Response(protocol.relayStream(upstream.body, runtime, provider, permit.model), {
        headers,
      });

    const chunks = [];
    for await (const chunk of responseText(upstream.body, runtime.signal)) chunks.push(chunk);
    const data = chunks.join("");
    const { response, completed } = protocol.readOutcome(data);
    if (!acceptedIdentity(provider, permit.model, response)) {
      await runtime.settle({ status: "failed" });
      return reply(502);
    }
    const settled = await runtime.settle(
      observedSettlement(provider, permit.model, completed ? "completed" : "failed", response),
    );
    return completed && settled && !runtime.signal.aborted
      ? new Response(data, { headers })
      : reply(502);
  } catch {
    await runtime.settle({ status: "unavailable" });
    return reply(502);
  }
}
