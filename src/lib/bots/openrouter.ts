import "server-only";

import { z } from "zod";

import { isCostUsd } from "@/lib/agent-runner/usage";
import { readForemanProviderJson } from "@/lib/factory-workflows/foreman-issuance";
import { fetchRefusingRedirects } from "@/lib/http/refuse-redirects";

import type { BotUsage } from "./contracts";
import { readBotCompletionStream } from "./openrouter-stream";

const endpoint = "https://openrouter.ai/api/v1/chat/completions";
const maxMeasuredAxis = 1_000_000_000;

export type BotToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

/**
 * A part of a multimodal member turn. Image parts are built only by the
 * worker, from images stored for the member's message (a `data:` URL).
 */
export type BotUserContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type BotChatMessage =
  | {
      role: "system";
      content: string;
      /**
       * How many leading characters of `content` are the same on every turn.
       * Never sent: a prompt-cached request splits the message there.
       */
      fixedChars?: number;
    }
  | { role: "user"; content: string | BotUserContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: BotToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type BotToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

/** No measurement: every axis unavailable. */
export const unavailableBotUsage: BotUsage = {
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
};

/** Cost is summed in whole pico-dollars (10^-12 USD): 12 decimal places, finer than OpenRouter reports. */
const picoDollarsPerUsd = 1e12;

/**
 * Adds two costs without float noise: 0.0000001 + 0.0007103 is 0.0007104, not
 * 0.0007103999999999999, so `bot_turns.cost_usd` (unscaled numeric) stores the
 * value the provider reported. Unavailable stays unavailable.
 */
export function addBotCost(left: number | null, right: number | null): number | null {
  if (left === null || right === null) return null;
  const sum = Math.round(left * picoDollarsPerUsd) + Math.round(right * picoDollarsPerUsd);
  return Number.isSafeInteger(sum) ? sum / picoDollarsPerUsd : left + right;
}

/** Sum per axis; an axis unavailable in either side stays unavailable. */
export function addBotUsage(total: BotUsage, next: BotUsage): BotUsage {
  const add = (left: number | null, right: number | null) =>
    left === null || right === null ? null : left + right;
  return {
    inputTokens: add(total.inputTokens, next.inputTokens),
    outputTokens: add(total.outputTokens, next.outputTokens),
    costUsd: addBotCost(total.costUsd, next.costUsd),
  };
}

/** Of a call's input tokens, how many were read from and written to the prompt cache. */
export type BotPromptCacheUsage = { readTokens: number | null; writeTokens: number | null };

export type BotCompletionOutcome =
  | {
      status: "completed";
      content: string | null;
      toolCalls: BotToolCall[];
      truncated: boolean;
      usage: BotUsage;
      /** Absent when the provider reported no prompt token details. */
      promptCache?: BotPromptCacheUsage;
    }
  | {
      status: "unauthorized" | "payment_required" | "unavailable" | "invalid_response" | "timeout";
      /** Unavailable when the request may have been charged. */
      usage: BotUsage;
    };

const tokenCount = z.number().int().nonnegative().max(maxMeasuredAxis);
const toolCallSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.literal("function").optional(),
  function: z.object({ name: z.string().min(1).max(64), arguments: z.string().max(32_000) }),
});
const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable(),
        message: z.object({
          role: z.literal("assistant"),
          content: z.string().nullable().optional(),
          tool_calls: z.array(toolCallSchema).max(16).nullable().optional(),
        }),
      }),
    )
    .length(1),
  usage: z.unknown().optional(),
});

function readUsage(value: unknown): BotUsage {
  const usage = z
    .object({ prompt_tokens: z.unknown(), completion_tokens: z.unknown(), cost: z.unknown() })
    .partial()
    .safeParse(value);
  if (!usage.success) return unavailableBotUsage;
  const cost = usage.data.cost;
  return {
    inputTokens: tokenCount.safeParse(usage.data.prompt_tokens).data ?? null,
    outputTokens: tokenCount.safeParse(usage.data.completion_tokens).data ?? null,
    costUsd: isCostUsd(cost) && cost <= maxMeasuredAxis ? cost : null,
  };
}

function readPromptCacheUsage(value: unknown): BotPromptCacheUsage | undefined {
  const usage = z
    .object({
      prompt_tokens_details: z
        .object({ cached_tokens: z.unknown(), cache_write_tokens: z.unknown() })
        .partial(),
    })
    .safeParse(value);
  if (!usage.success) return undefined;
  const details = usage.data.prompt_tokens_details;
  return {
    readTokens: tokenCount.safeParse(details.cached_tokens).data ?? null,
    writeTokens: tokenCount.safeParse(details.cache_write_tokens).data ?? null,
  };
}

/** Anthropic models cache a prompt only up to the text parts a request marks. */
const cacheControl = { type: "ephemeral" } as const;
const cachedText = (text: string) => ({ type: "text" as const, text, cache_control: cacheControl });

/**
 * The messages with cache breakpoints (the provider allows four; this sets at
 * most three). Only the split into parts changes: joined, the text parts are
 * the original strings.
 *
 * - After the fixed start of the first system message: tools and rules are
 *   reused by later turns.
 * - At the end of the first system message: reused by later calls of the turn,
 *   also by one that changes `tool_choice`, which drops the cached messages.
 * - With `conversation`, on the newest member or tool message: the next call of
 *   the turn repeats everything up to it.
 */
function withCacheBreakpoints(messages: readonly BotChatMessage[], conversation: boolean) {
  const newest = conversation
    ? messages.map(({ role }) => role === "user" || role === "tool").lastIndexOf(true)
    : -1;
  return messages.map((message, index) => {
    if (message.role === "system") {
      const { role, content, fixedChars = 0 } = message;
      if (index !== 0 || !content.trim()) return { role, content };
      const parts = [content.slice(0, fixedChars), content.slice(fixedChars)];
      // The provider refuses a breakpoint on blank text.
      return parts.every((part) => part.trim())
        ? { role, content: parts.map(cachedText) }
        : { role, content: [cachedText(content)] };
    }
    if (index !== newest || (message.role !== "user" && message.role !== "tool")) return message;
    if (typeof message.content === "string")
      return message.content.trim()
        ? { ...message, content: [cachedText(message.content)] }
        : message;
    const last = message.content
      .map((part) => part.type === "text" && part.text.trim() !== "")
      .lastIndexOf(true);
    return {
      ...message,
      content: message.content.map((part, at) =>
        at === last && part.type === "text" ? cachedText(part.text) : part,
      ),
    };
  });
}

/** The messages as sent without caching: `fixedChars` is ours, not the provider's. */
const withoutCacheHints = (messages: readonly BotChatMessage[]) =>
  messages.map((message) =>
    message.role === "system" ? { role: message.role, content: message.content } : message,
  );

/**
 * One chat completion with tools through OpenRouter, billed to the workspace's
 * own key. Never throws: transport, status and shape failures map to an
 * outcome. The key goes only into the Authorization header.
 *
 * With `onContent`, the request streams (`stream: true`, usage included) and
 * each content delta is handed to `onContent` as it arrives; the outcome is
 * the same as the non-streaming call's for the same answer, within the same
 * bounds (the raw event stream within `maxStreamBytes`, the assembled answer
 * within `maxResponseBytes`). Without it, the call does not stream.
 *
 * With `cacheKey`, an Anthropic model's request marks the prompt for caching:
 * a write costs 1.25 times the input price and lasts 5 minutes, a read costs a
 * tenth or less. Leave it out of a one-off call, which would only pay for the
 * write. Requests to other models are the same with or without it.
 */
export async function requestBotCompletion({
  apiKey,
  model,
  messages,
  tools,
  toolChoice,
  maxTokens,
  maxResponseBytes,
  signal,
  fetcher = fetch,
  onContent,
  maxStreamBytes = maxResponseBytes,
  cacheKey,
}: {
  apiKey: string;
  model: string;
  messages: readonly BotChatMessage[];
  tools: readonly BotToolDefinition[];
  toolChoice: "auto" | "none";
  maxTokens: number;
  maxResponseBytes: number;
  signal: AbortSignal;
  fetcher?: typeof fetch;
  /** Streams the call; receives each content delta. */
  onContent?: (delta: string) => void;
  /** Bound of the raw event stream when streaming. */
  maxStreamBytes?: number;
  /**
   * Opaque id shared by the calls that repeat a prompt. OpenRouter sends them
   * to the same provider, where the cache is.
   */
  cacheKey?: string;
}): Promise<BotCompletionOutcome> {
  if (signal.aborted)
    return { status: "timeout", usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 } };
  const caches = cacheKey !== undefined && model.startsWith("anthropic/");
  const body = JSON.stringify({
    model,
    messages: caches
      ? // No call follows one that may not use tools, so nothing would read its conversation.
        withCacheBreakpoints(messages, tools.length > 0 && toolChoice === "auto")
      : withoutCacheHints(messages),
    // A call without tools (the thread summary) sends neither field: some
    // providers refuse an empty tool list.
    ...(tools.length ? { tools, tool_choice: toolChoice } : {}),
    max_tokens: maxTokens,
    stream: Boolean(onContent),
    usage: { include: true },
    provider: { require_parameters: true, data_collection: "deny" },
    ...(caches ? { session_id: cacheKey } : {}),
  });
  let response: Response;
  try {
    response = await fetchRefusingRedirects(
      endpoint,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: onContent ? "text/event-stream" : "application/json",
        },
        cache: "no-store",
        signal,
        body,
      },
      fetcher,
    );
  } catch {
    return { status: signal.aborted ? "timeout" : "unavailable", usage: unavailableBotUsage };
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    // A refused key or empty balance is rejected before inference: nothing is charged.
    const none = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    if (response.status === 401 || response.status === 403)
      return { status: "unauthorized", usage: none };
    if (response.status === 402) return { status: "payment_required", usage: none };
    return { status: "unavailable", usage: unavailableBotUsage };
  }
  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (onContent && contentType === "text/event-stream") {
    if (!response.body) return { status: "invalid_response", usage: unavailableBotUsage };
    const streamed = await readBotCompletionStream(response.body, {
      signal,
      maxStreamBytes,
      maxAssembledBytes: maxResponseBytes,
      onContent,
    });
    if (streamed.kind === "timeout") return { status: "timeout", usage: unavailableBotUsage };
    const usage = readUsage(streamed.usage);
    if (streamed.kind === "unavailable") return { status: "unavailable", usage };
    if (streamed.kind === "invalid") return { status: "invalid_response", usage };
    return completedOutcome(streamed.content, streamed.toolCalls, streamed.finishReason, {
      usage,
      promptCache: readPromptCacheUsage(streamed.usage),
    });
  }
  // A non-streaming answer (also accepted when streaming was asked for).
  let reply: unknown;
  try {
    reply = await readForemanProviderJson(response, signal, maxResponseBytes);
  } catch {
    return { status: signal.aborted ? "timeout" : "unavailable", usage: unavailableBotUsage };
  }
  if (signal.aborted) return { status: "timeout", usage: unavailableBotUsage };
  const rawUsage = (reply as { usage?: unknown } | null)?.usage;
  const usage = readUsage(rawUsage);
  const parsed = completionSchema.safeParse(reply);
  if (!parsed.success) return { status: "invalid_response", usage };
  const [choice] = parsed.data.choices;
  const toolCalls = (choice!.message.tool_calls ?? []).map((call) => ({
    id: call.id,
    type: "function" as const,
    function: { name: call.function.name, arguments: call.function.arguments },
  }));
  return completedOutcome(choice!.message.content, toolCalls, choice!.finish_reason, {
    usage,
    promptCache: readPromptCacheUsage(rawUsage),
  });
}

function completedOutcome(
  rawContent: string | null | undefined,
  toolCalls: BotToolCall[],
  finishReason: string | null,
  { usage, promptCache }: { usage: BotUsage; promptCache: BotPromptCacheUsage | undefined },
): BotCompletionOutcome {
  const content = rawContent?.trim() ? rawContent : null;
  if (toolCalls.length === 0 && content === null) return { status: "invalid_response", usage };
  return {
    status: "completed",
    content,
    toolCalls,
    truncated: finishReason === "length",
    usage,
    ...(promptCache ? { promptCache } : {}),
  };
}
