import "server-only";

import { z } from "zod";

/**
 * Incremental reading of a streamed chat completion (server-sent events). The
 * parts of a chat completion the bot uses are assembled from the chunks:
 * content deltas in order, tool-call deltas by index, the last
 * `finish_reason`, and the usage chunk. Comment and keep-alive lines (`:`),
 * fields other than `data`, and anything after `data: [DONE]` are ignored.
 *
 * Bounded like the non-streaming response: the raw stream by `maxStreamBytes`
 * (event framing repeats ids and metadata on every chunk, so it is larger than
 * the same answer as one JSON object), and the assembled content and tool-call
 * arguments together by `maxAssembledBytes`, the non-streaming body cap. One
 * choice only (index 0), at most 16 tool calls.
 */

export type BotStreamToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type BotStreamResult =
  | {
      kind: "completed";
      content: string;
      toolCalls: BotStreamToolCall[];
      finishReason: string;
      /** The raw `usage` object of the last chunk that carried one. */
      usage: unknown;
    }
  /** The provider reported an error in the stream, or the stream ended early. */
  | { kind: "unavailable"; usage: unknown }
  /** The stream broke a bound or did not have the expected shape. */
  | { kind: "invalid"; usage: unknown }
  | { kind: "timeout" };

const maxToolCalls = 16;

const toolCallDeltaSchema = z.object({
  index: z
    .number()
    .int()
    .nonnegative()
    .max(maxToolCalls - 1),
  id: z.string().max(200).nullish(),
  type: z.literal("function").nullish(),
  function: z
    .object({ name: z.string().max(64).nullish(), arguments: z.string().nullish() })
    .nullish(),
});

const chunkSchema = z.object({
  error: z.unknown().optional(),
  choices: z
    .array(
      z.object({
        index: z.literal(0).optional(),
        finish_reason: z.string().nullish(),
        delta: z
          .object({
            content: z.string().nullish(),
            tool_calls: z.array(toolCallDeltaSchema).max(maxToolCalls).nullish(),
          })
          .nullish(),
      }),
    )
    .max(1)
    .optional(),
  usage: z.unknown().optional(),
});

const assembledToolCallSchema = z.object({
  id: z.string().min(1).max(200),
  function: z.object({ name: z.string().min(1).max(64), arguments: z.string().max(32_000) }),
});

class StreamInvalid extends Error {}

/**
 * Reads a `text/event-stream` chat completion. Calls `onContent` with each
 * content delta as it arrives (a throwing callback is ignored). Never throws.
 */
export async function readBotCompletionStream(
  body: ReadableStream<Uint8Array>,
  {
    signal,
    maxStreamBytes,
    maxAssembledBytes,
    onContent,
  }: {
    signal: AbortSignal;
    maxStreamBytes: number;
    maxAssembledBytes: number;
    onContent: (delta: string) => void;
  },
): Promise<BotStreamResult> {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const encoder = new TextEncoder();

  let content = "";
  const calls: Array<{ id: string; name: string; arguments: string }> = [];
  let finishReason: string | null = null;
  let usage: unknown = undefined;
  let streamBytes = 0;
  let assembledBytes = 0;
  let done = false;
  let failed = false;
  let pending = "";
  let data: string[] = [];

  const decode = (bytes?: Uint8Array) => {
    try {
      return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode();
    } catch {
      throw new StreamInvalid();
    }
  };

  const assemble = (text: string) => {
    assembledBytes += encoder.encode(text).byteLength;
    if (assembledBytes > maxAssembledBytes) throw new StreamInvalid();
  };

  const dispatch = (payload: string) => {
    if (payload === "[DONE]") {
      done = true;
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch {
      throw new StreamInvalid();
    }
    const chunk = chunkSchema.safeParse(json);
    if (!chunk.success) throw new StreamInvalid();
    if (chunk.data.usage !== undefined && chunk.data.usage !== null) usage = chunk.data.usage;
    const [choice] = chunk.data.choices ?? [];
    if (chunk.data.error !== undefined && chunk.data.error !== null) {
      failed = true;
      return;
    }
    if (!choice) return;
    if (choice.finish_reason) {
      if (choice.finish_reason === "error") failed = true;
      finishReason = choice.finish_reason;
    }
    const delta = choice.delta;
    if (delta?.content) {
      assemble(delta.content);
      content += delta.content;
      try {
        onContent(delta.content);
      } catch {
        // Publishing is best effort and never fails the call.
      }
    }
    for (const part of delta?.tool_calls ?? []) {
      // Indexes arrive in order: a new call starts at the next index.
      if (part.index > calls.length) throw new StreamInvalid();
      const call = (calls[part.index] ??= { id: "", name: "", arguments: "" });
      if (part.id && !call.id) call.id = part.id;
      if (part.function?.name && !call.name) call.name = part.function.name;
      if (part.function?.arguments) {
        assemble(part.function.arguments);
        call.arguments += part.function.arguments;
      }
    }
  };

  /** Splits complete lines off `pending`; a blank line ends an event. */
  const consume = (final: boolean) => {
    for (;;) {
      const newline = pending.search(/\r\n|\r|\n/);
      if (newline < 0) break;
      // A lone CR at the end may be the first half of CRLF: wait for more.
      if (!final && pending[newline] === "\r" && newline === pending.length - 1) break;
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + (pending.startsWith("\r\n", newline) ? 2 : 1));
      if (line === "") {
        if (data.length) dispatch(data.join("\n"));
        data = [];
        if (done || failed) return;
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      if (field !== "data") continue;
      const value = colon < 0 ? "" : line.slice(colon + 1);
      data.push(value.startsWith(" ") ? value.slice(1) : value);
    }
    if (final && data.length && !done && !failed) {
      dispatch(data.join("\n"));
      data = [];
    }
  };

  try {
    while (!done && !failed) {
      const chunk = await reader.read();
      if (signal.aborted) return { kind: "timeout" };
      if (chunk.done) {
        pending += decode();
        consume(true);
        break;
      }
      streamBytes += chunk.value.byteLength;
      if (streamBytes > maxStreamBytes) return { kind: "invalid", usage };
      pending += decode(chunk.value);
      consume(false);
    }
  } catch (error) {
    if (signal.aborted) return { kind: "timeout" };
    // A malformed or over-bound stream; anything else is the transport.
    return { kind: error instanceof StreamInvalid ? "invalid" : "unavailable", usage };
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
  if (signal.aborted) return { kind: "timeout" };
  if (failed) return { kind: "unavailable", usage };
  // The connection closed before the provider said how the answer ended.
  if (finishReason === null) return { kind: "unavailable", usage };
  const toolCalls: BotStreamToolCall[] = [];
  for (const call of calls) {
    const parsed = assembledToolCallSchema.safeParse({
      id: call.id,
      function: { name: call.name, arguments: call.arguments },
    });
    if (!parsed.success) return { kind: "invalid", usage };
    toolCalls.push({
      id: parsed.data.id,
      type: "function",
      function: { name: parsed.data.function.name, arguments: parsed.data.function.arguments },
    });
  }
  return { kind: "completed", content, toolCalls, finishReason, usage };
}
