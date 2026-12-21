import { describe, expect, it, vi } from "vitest";

import { requestBotCompletion, type BotCompletionOutcome } from "./openrouter";

// Shapes trimmed from real streamed chat completions: every chunk repeats the
// response's id and metadata, the first delta carries the role, a tool call's
// id and name come in its first delta and its arguments in pieces, and the
// last chunk before `[DONE]` repeats the finish reason with the usage.
const meta = {
  id: "gen-fixture",
  object: "chat.completion.chunk",
  created: 1,
  model: "test/model",
};
const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra = {}) =>
  `data: ${JSON.stringify({
    ...meta,
    choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: finish }],
    ...extra,
  })}\n\n`;
const usage = { prompt_tokens: 18, completion_tokens: 9, total_tokens: 27, cost: 0.0000081 };
const usageChunk = (finish = "stop") => chunk({ content: "" }, finish, { usage });
const done = "data: [DONE]\n\n";

const contentStream = [
  ": OPENROUTER PROCESSING\n\n",
  chunk({ content: "one" }),
  chunk({ content: ", two" }),
  chunk({ content: ", three" }),
  chunk({ content: "" }, "stop"),
  usageChunk(),
  done,
];
const toolStream = [
  chunk({
    content: null,
    tool_calls: [
      {
        index: 0,
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: "" },
      },
    ],
  }),
  chunk({ content: null, tool_calls: [{ index: 0, function: { arguments: '{"' } }] }),
  chunk({ content: null, tool_calls: [{ index: 0, function: { arguments: 'city":"' } }] }),
  chunk({ content: null, tool_calls: [{ index: 0, function: { arguments: 'Paris"}' } }] }),
  chunk({ content: "" }, "tool_calls"),
  usageChunk("tool_calls"),
  done,
];

const encoder = new TextEncoder();

/** A response whose body arrives in exactly these byte pieces. */
function sse(pieces: Array<string | Uint8Array>, init: { contentType?: string } = {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces)
        controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
      controller.close();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": init.contentType ?? "text/event-stream" },
  });
}

/** Splits text into byte pieces of `size`, cutting through UTF-8 sequences. */
function bytePieces(text: string, size: number) {
  const bytes = encoder.encode(text);
  const pieces: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += size)
    pieces.push(bytes.slice(start, start + size));
  return pieces;
}

async function call(
  response: Response | (() => Promise<Response>),
  options: { signal?: AbortSignal; maxResponseBytes?: number; maxStreamBytes?: number } = {},
) {
  const deltas: string[] = [];
  const bodies: Array<Record<string, unknown>> = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    bodies.push((await request.json()) as Record<string, unknown>);
    expect(request.headers.get("Accept")).toBe("text/event-stream");
    return typeof response === "function" ? response() : response;
  });
  const outcome: BotCompletionOutcome = await requestBotCompletion({
    apiKey: "sk-or-v1-synthetic",
    model: "test/model",
    messages: [{ role: "user", content: "Count." }],
    tools: [],
    toolChoice: "auto",
    maxTokens: 40,
    maxResponseBytes: options.maxResponseBytes ?? 256 * 1024,
    maxStreamBytes: options.maxStreamBytes ?? 4 * 1024 * 1024,
    signal: options.signal ?? AbortSignal.timeout(5_000),
    fetcher,
    onContent: (delta) => deltas.push(delta),
  });
  return { outcome, deltas, bodies };
}

describe("requestBotCompletion streaming", () => {
  it("asks for a stream with usage and assembles the content in order", async () => {
    const { outcome, deltas, bodies } = await call(sse(contentStream));
    expect(bodies[0]).toMatchObject({ stream: true, usage: { include: true } });
    expect(deltas).toEqual(["one", ", two", ", three"]);
    expect(outcome).toEqual({
      status: "completed",
      content: "one, two, three",
      toolCalls: [],
      truncated: false,
      usage: { inputTokens: 18, outputTokens: 9, costUsd: 0.0000081 },
    });
  });

  it("reads events split anywhere, including inside a UTF-8 character and a CRLF", async () => {
    const text = [
      chunk({ content: "Café 🙂 " }),
      chunk({ content: "naïve — 日本" }),
      usageChunk(),
      done,
    ]
      .join("")
      .replaceAll("\n", "\r\n");
    for (const size of [1, 2, 3, 7, 64]) {
      const { outcome, deltas } = await call(sse(bytePieces(text, size)));
      expect(deltas.join("")).toBe("Café 🙂 naïve — 日本");
      expect(outcome).toMatchObject({ status: "completed", content: "Café 🙂 naïve — 日本" });
    }
  });

  it("assembles a tool call's arguments across deltas, by index", async () => {
    const { outcome, deltas } = await call(sse(toolStream));
    expect(deltas).toEqual([]);
    expect(outcome).toEqual({
      status: "completed",
      content: null,
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' },
        },
      ],
      truncated: false,
      usage: { inputTokens: 18, outputTokens: 9, costUsd: 0.0000081 },
    });
  });

  it("assembles two tool calls and keeps text written before them", async () => {
    const { outcome, deltas } = await call(
      sse([
        chunk({ content: "Let me look." }),
        chunk({ tool_calls: [{ index: 0, id: "a", function: { name: "one", arguments: "{}" } }] }),
        chunk({ tool_calls: [{ index: 1, id: "b", function: { name: "two", arguments: "{" } }] }),
        chunk({ tool_calls: [{ index: 1, function: { arguments: "}" } }] }),
        usageChunk("tool_calls"),
        done,
      ]),
    );
    expect(deltas).toEqual(["Let me look."]);
    expect(outcome).toMatchObject({
      status: "completed",
      content: "Let me look.",
      toolCalls: [
        { id: "a", function: { name: "one", arguments: "{}" } },
        { id: "b", function: { name: "two", arguments: "{}" } },
      ],
    });
  });

  it("reads usage from the last chunk that has it, and keeps it unknown when none came", async () => {
    const { outcome } = await call(
      sse([chunk({ content: "Hi" }), chunk({ content: "" }, "stop"), done]),
    );
    expect(outcome).toMatchObject({
      status: "completed",
      content: "Hi",
      usage: { inputTokens: null, outputTokens: null, costUsd: null },
    });
  });

  it("marks a cut answer truncated", async () => {
    const { outcome } = await call(
      sse([chunk({ content: "one, two" }), usageChunk("length"), done]),
    );
    expect(outcome).toMatchObject({ status: "completed", truncated: true });
  });

  it("ignores comments, other fields and anything after [DONE]", async () => {
    const { outcome, deltas } = await call(
      sse([
        ": OPENROUTER PROCESSING\n\n",
        "event: message\nid: 1\nretry: 10\n",
        chunk({ content: "Hi" }),
        ":keep-alive\n\n",
        usageChunk(),
        done,
        chunk({ content: " again" }),
        "data: not json\n\n",
      ]),
    );
    expect(deltas).toEqual(["Hi"]);
    expect(outcome).toMatchObject({ status: "completed", content: "Hi" });
  });

  it("fails as unavailable on a mid-stream error, with the usage it reported", async () => {
    const { outcome } = await call(
      sse([
        chunk({ content: "Partial" }),
        `data: ${JSON.stringify({
          ...meta,
          error: { code: "server_error", message: "Provider disconnected" },
          choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
        })}\n\n`,
        done,
      ]),
    );
    expect(outcome).toEqual({
      status: "unavailable",
      usage: { inputTokens: null, outputTokens: null, costUsd: null },
    });
    const withUsage = await call(
      sse([chunk({ content: "Partial" }), chunk({ content: "" }, "error", { usage }), done]),
    );
    expect(withUsage.outcome).toEqual({
      status: "unavailable",
      usage: { inputTokens: 18, outputTokens: 9, costUsd: 0.0000081 },
    });
  });

  it("fails as unavailable when the stream ends before a finish reason", async () => {
    const { outcome } = await call(sse([chunk({ content: "Partial" })]));
    expect(outcome.status).toBe("unavailable");
  });

  it("refuses more than one choice, a choice other than the first, and malformed chunks", async () => {
    const two = `data: ${JSON.stringify({
      ...meta,
      choices: [
        { index: 0, delta: { content: "a" }, finish_reason: null },
        { index: 1, delta: { content: "b" }, finish_reason: null },
      ],
    })}\n\n`;
    const second = `data: ${JSON.stringify({
      ...meta,
      choices: [{ index: 1, delta: { content: "b" }, finish_reason: null }],
    })}\n\n`;
    for (const bad of [two, second, "data: {not json\n\n", 'data: {"choices":"no"}\n\n']) {
      const { outcome } = await call(sse([bad, usageChunk(), done]));
      expect(outcome.status).toBe("invalid_response");
    }
  });

  it("refuses a tool call that skips an index, has no id or name, or more than 16 calls", async () => {
    const skipped = chunk({
      tool_calls: [{ index: 1, id: "b", function: { name: "two", arguments: "{}" } }],
    });
    const nameless = chunk({ tool_calls: [{ index: 0, id: "a", function: { arguments: "{}" } }] });
    const seventeenth = chunk({
      tool_calls: [{ index: 16, id: "q", function: { name: "x", arguments: "{}" } }],
    });
    for (const bad of [skipped, nameless, seventeenth]) {
      const { outcome } = await call(sse([bad, usageChunk("tool_calls"), done]));
      expect(outcome.status).toBe("invalid_response");
    }
  });

  it("refuses an answer with neither text nor tool calls", async () => {
    const { outcome } = await call(sse([chunk({ content: "  " }), usageChunk(), done]));
    expect(outcome).toMatchObject({ status: "invalid_response", usage: { inputTokens: 18 } });
  });

  it("refuses a stream past its byte bound, and an answer past the response bound", async () => {
    const long = Array.from({ length: 50 }, () => chunk({ content: "word " }));
    const overStream = await call(sse([...long, usageChunk(), done]), { maxStreamBytes: 2_000 });
    expect(overStream.outcome.status).toBe("invalid_response");
    // The stream itself is small enough; the assembled text is not.
    const overAnswer = await call(sse([...long, usageChunk(), done]), { maxResponseBytes: 100 });
    expect(overAnswer.outcome.status).toBe("invalid_response");
    expect(overAnswer.deltas.join("").length).toBeLessThanOrEqual(100);
  });

  it("refuses invalid UTF-8", async () => {
    const bad = new Uint8Array([
      ...encoder.encode('data: {"choices":[{"delta":{"content":"'),
      0xff,
    ]);
    const { outcome } = await call(sse([bad, encoder.encode('"}}]}\n\n'), usageChunk(), done]));
    expect(outcome.status).toBe("invalid_response");
  });

  it("times out when the signal aborts mid-stream, and stops reading", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(encoder.encode(chunk({ content: "Hello" })));
      },
      cancel() {
        cancelled = true;
      },
    });
    const pending = call(new Response(body, { headers: { "Content-Type": "text/event-stream" } }), {
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const { outcome, deltas } = await pending;
    expect(deltas).toEqual(["Hello"]);
    expect(outcome).toEqual({
      status: "timeout",
      usage: { inputTokens: null, outputTokens: null, costUsd: null },
    });
    expect(cancelled).toBe(true);
  });

  it("fails as unavailable when the connection breaks mid-stream", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(encoder.encode(chunk({ content: "Hello" })));
        stream.error(new TypeError("terminated"));
      },
    });
    const { outcome } = await call(
      new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    );
    expect(outcome.status).toBe("unavailable");
  });

  it("maps a refused request exactly as without streaming", async () => {
    const refused = await call(Response.json({ error: { code: 401 } }, { status: 401 }));
    expect(refused.outcome).toEqual({
      status: "unauthorized",
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
  });

  it("accepts a non-streaming answer, and nothing else, when a stream was asked for", async () => {
    const json = await call(
      Response.json({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Hi" } }],
        usage,
      }),
    );
    expect(json.outcome).toMatchObject({ status: "completed", content: "Hi" });
    expect(json.deltas).toEqual([]);
    const other = await call(sse(contentStream, { contentType: "text/plain" }));
    expect(other.outcome.status).toBe("invalid_response");
  });

  it("never lets a throwing callback fail the call", async () => {
    const outcome = await requestBotCompletion({
      apiKey: "sk-or-v1-synthetic",
      model: "test/model",
      messages: [{ role: "user", content: "Count." }],
      tools: [],
      toolChoice: "auto",
      maxTokens: 40,
      maxResponseBytes: 64 * 1024,
      signal: AbortSignal.timeout(5_000),
      fetcher: async () => sse(contentStream),
      onContent: () => {
        throw new Error("publisher broke");
      },
    });
    expect(outcome).toMatchObject({ status: "completed", content: "one, two, three" });
  });
});

describe("requestBotCompletion without a content callback", () => {
  it("sends the same non-streaming request as before and reads JSON", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const accepts: Array<string | null> = [];
    const outcome = await requestBotCompletion({
      apiKey: "sk-or-v1-synthetic",
      model: "test/model",
      messages: [{ role: "user", content: "Count." }],
      tools: [],
      toolChoice: "none",
      maxTokens: 40,
      maxResponseBytes: 1024,
      signal: AbortSignal.timeout(5_000),
      fetcher: async (input, init) => {
        const request = new Request(input, init);
        accepts.push(request.headers.get("Accept"));
        bodies.push((await request.json()) as Record<string, unknown>);
        return Response.json({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Hi" } }],
          usage,
        });
      },
    });
    expect(bodies).toEqual([
      {
        model: "test/model",
        messages: [{ role: "user", content: "Count." }],
        max_tokens: 40,
        stream: false,
        usage: { include: true },
        provider: { require_parameters: true, data_collection: "deny" },
      },
    ]);
    expect(accepts).toEqual(["application/json"]);
    expect(outcome).toEqual({
      status: "completed",
      content: "Hi",
      toolCalls: [],
      truncated: false,
      usage: { inputTokens: 18, outputTokens: 9, costUsd: 0.0000081 },
    });
  });

  it("does not read an event stream", async () => {
    const outcome = await requestBotCompletion({
      apiKey: "sk-or-v1-synthetic",
      model: "test/model",
      messages: [{ role: "user", content: "Count." }],
      tools: [],
      toolChoice: "none",
      maxTokens: 40,
      maxResponseBytes: 1024,
      signal: AbortSignal.timeout(5_000),
      fetcher: async () => sse(contentStream),
    });
    expect(outcome.status).toBe("invalid_response");
  });
});
