import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { BENCHMARK_INFERENCE_PROVIDERS } from "./inference-providers";
import { relayBenchmarkInference, type BenchmarkInferenceRelayStore } from "./inference-relay";
import { chatCompletionsRequestSchema } from "./inference-relay-chat";

// The OpenRouter chat-completions relay. The fixtures are responses captured
// from openrouter.ai for this relay: a streamed answer and a non-streamed one.

const openrouter = BENCHMARK_INFERENCE_PROVIDERS.openrouter;
const openai = BENCHMARK_INFERENCE_PROVIDERS.openai;
const requestId = "73600000-0000-4000-8000-000000000001";
const identity = { teamId: "team_fixture", projectId: "prj_fixture", sandboxId: "sbx_fixture" };
const streamFixture = readFileSync(
  new URL("./fixtures/openrouter-chat-stream.sse", import.meta.url),
  "utf8",
);
const completionFixture = readFileSync(
  new URL("./fixtures/openrouter-chat-completion.json", import.meta.url),
  "utf8",
);
const streamedModel = "deepseek/deepseek-chat-v3.1";
const completedModel = "google/gemini-2.5-flash-lite";

function chunk(fields: Record<string, unknown>) {
  return {
    id: "gen-fixture",
    object: "chat.completion.chunk",
    model: streamedModel,
    provider: "DeepInfra",
    choices: [{ index: 0, delta: { content: "x" }, finish_reason: null }],
    ...fields,
  };
}

function sse(...frames: Array<unknown>) {
  return frames
    .map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`)
    .join("");
}

function fixture(
  input: {
    model?: string;
    providerId?: "openai" | "openrouter";
    url?: string;
    body?: Record<string, unknown>;
    upstream?: () => Response;
  } = {},
) {
  const model = input.model ?? streamedModel;
  const store = {
    bind: vi.fn<BenchmarkInferenceRelayStore["bind"]>().mockResolvedValue(true),
    begin: vi.fn<BenchmarkInferenceRelayStore["begin"]>().mockResolvedValue({
      requestId,
      model,
      deadlineAt: new Date(Date.now() + 30_000).toISOString(),
      encryptedApiKey: "sealed-fixture",
      providerId: input.providerId ?? "openrouter",
    }),
    finish: vi.fn<BenchmarkInferenceRelayStore["finish"]>().mockResolvedValue(true),
    isOpen: vi.fn<BenchmarkInferenceRelayStore["isOpen"]>().mockResolvedValue(true),
    recordModelConflict: vi
      .fn<BenchmarkInferenceRelayStore["recordModelConflict"]>()
      .mockResolvedValue(true),
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(
      async () =>
        input.upstream?.() ??
        new Response(streamFixture, { headers: { "Content-Type": "text/event-stream" } }),
    );
  const body = input.body ?? {
    model,
    messages: [
      { role: "system", content: "You are a coding agent." },
      { role: "user", content: [{ type: "text", text: "Say hi." }] },
    ],
    max_tokens: 32,
    stream: true,
    stream_options: { include_usage: true },
  };
  const relay = () =>
    relayBenchmarkInference(
      new Request(input.url ?? openrouter.inferenceUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer proxy-injected" },
        body: JSON.stringify(body),
      }),
      identity,
      {
        store,
        providerId: input.providerId ?? "openrouter",
        fetch,
        decrypt: () => "provider-fixture",
      },
    );
  return { store, fetch, relay };
}

function settlement(store: { finish: ReturnType<typeof vi.fn> }) {
  expect(store.finish).toHaveBeenCalledOnce();
  return store.finish.mock.calls[0]?.[1];
}

describe("OpenRouter chat-completions relay", () => {
  it("relays a captured stream and settles its model, upstream, and usage", async () => {
    const proof = fixture();

    const response = await proof.relay();
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    const forwarded = await response.text();

    // Every data frame is forwarded unchanged, ending with the terminator.
    expect(forwarded).toBe(streamFixture.replace(/\n*$/, "\n\n"));
    expect(settlement(proof.store)).toEqual({
      status: "completed",
      observedModel: streamedModel,
      inputTokens: 7,
      outputTokens: 12,
      cachedInputTokens: 0,
      reasoningOutputTokens: 0,
    });
    const [url, init] = proof.fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer provider-fixture");
    // The chat body is forwarded as parsed, with no Responses-only field added.
    expect(JSON.parse(String(init?.body))).not.toHaveProperty("store");
  });

  it("relays a captured non-streamed completion", async () => {
    const proof = fixture({
      model: completedModel,
      body: {
        model: completedModel,
        messages: [{ role: "user", content: "Say hi." }],
        max_tokens: 32,
      },
      upstream: () =>
        new Response(completionFixture, { headers: { "Content-Type": "application/json" } }),
    });

    const response = await proof.relay();

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(completionFixture);
    expect(settlement(proof.store)).toEqual({
      status: "completed",
      observedModel: completedModel,
      inputTokens: 4,
      outputTokens: 2,
      cachedInputTokens: 0,
      reasoningOutputTokens: 0,
    });
  });

  it("accepts the tool-calling turn OpenCode sends", async () => {
    const proof = fixture({
      body: {
        model: streamedModel,
        messages: [
          { role: "system", content: "You are a coding agent." },
          { role: "user", content: "List the files." },
          {
            role: "assistant",
            content: "",
            reasoning_content: "I should list them.",
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "bash", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "call_1", content: "README.md" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "bash",
              description: "Run a command.",
              parameters: { type: "object" },
            },
          },
        ],
        tool_choice: "auto",
        max_tokens: 32000,
        temperature: 0,
        top_p: 1,
        prompt_cache_key: "ses_fixture",
        reasoning: { enabled: false },
        stream: true,
        stream_options: { include_usage: true },
      },
    });

    expect((await proof.relay()).status).toBe(200);
    expect(proof.fetch).toHaveBeenCalledOnce();
  });

  // Requests OpenCode 1.2.27 and 1.19.6 sent to OpenRouter for a DeepSeek and
  // a Gemini model while reading and editing a file: the title request and the
  // last tool-calling turn of each run. Long strings are cut short; every
  // field and every tool schema is as the CLI sent it.
  it("accepts the requests OpenCode sent to OpenRouter", () => {
    const captured = JSON.parse(
      readFileSync(new URL("./fixtures/opencode-chat-requests.json", import.meta.url), "utf8"),
    ) as Array<{ opencode: string; request: { model: string; tools?: unknown[] } }>;

    expect(captured.map(({ opencode, request }) => `${opencode} ${request.model}`).sort()).toEqual(
      ["1.19.6", "1.2.27"]
        .flatMap((version) =>
          ["deepseek/deepseek-v4-flash", "google/gemini-3.1-flash-lite"].flatMap((model) => [
            `${version} ${model}`,
            `${version} ${model}`,
          ]),
        )
        .sort(),
    );
    expect(captured.some(({ request }) => (request.tools?.length ?? 0) > 0)).toBe(true);
    for (const { request } of captured) {
      const parsed = chatCompletionsRequestSchema.safeParse(request);
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    }
  });

  it.each([
    ["models", { models: ["openai/gpt-4.1-2025-04-14"] }],
    ["provider", { provider: { order: ["DeepInfra"] } }],
    ["route", { route: "fallback" }],
    ["plugins", { plugins: [{ id: "web" }] }],
    ["transforms", { transforms: ["middle-out"] }],
    ["web_search_options", { web_search_options: {} }],
  ])("refuses the routing field %s before anything is reserved or sent", async (_, extra) => {
    const proof = fixture({
      body: { model: streamedModel, messages: [{ role: "user", content: "hi" }], ...extra },
    });

    expect((await proof.relay()).status).toBe(400);
    expect(proof.store.begin).not.toHaveBeenCalled();
    expect(proof.fetch).not.toHaveBeenCalled();
  });

  it.each(["deepseek-chat", "deepseek/deepseek-chat-v3.1:free", "openrouter/auto/extra"])(
    "refuses the model id %j outside the registry pattern",
    async (model) => {
      const proof = fixture({ body: { model, messages: [{ role: "user", content: "hi" }] } });

      expect((await proof.relay()).status).toBe(400);
      expect(proof.store.begin).not.toHaveBeenCalled();
    },
  );

  it("settles a stream cut off by its token limit as failed with its identity", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(
          sse(
            chunk({}),
            chunk({
              choices: [{ index: 0, delta: {}, finish_reason: "length" }],
              usage: { prompt_tokens: 5, completion_tokens: 32 },
            }),
            "[DONE]",
          ),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });

    await expect((await proof.relay()).text()).rejects.toThrow();
    expect(settlement(proof.store)).toEqual({
      status: "failed",
      observedModel: streamedModel,
      inputTokens: 5,
      outputTokens: 32,
    });
  });

  it("settles a stream whose model changes mid-answer as failed", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(sse(chunk({}), chunk({ model: "deepseek/other-model" }), "[DONE]"), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    });

    await expect((await proof.relay()).text()).rejects.toThrow();
    // The model already forwarded stays on the failed request, and the other
    // one is recorded beside it once the settlement is in.
    expect(settlement(proof.store)).toEqual({ status: "failed", observedModel: streamedModel });
    expect(proof.store.recordModelConflict).toHaveBeenCalledExactlyOnceWith(
      requestId,
      "deepseek/other-model",
      expect.any(AbortSignal),
    );
    expect(proof.store.finish.mock.invocationCallOrder[0]).toBeLessThan(
      proof.store.recordModelConflict.mock.invocationCallOrder[0]!,
    );
  });

  it("records a model conflict once more when the call fails, and never for one model", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(sse(chunk({}), chunk({ model: "deepseek/other-model" }), "[DONE]"), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    });
    proof.store.recordModelConflict.mockRejectedValueOnce(new Error("Call failed."));

    await expect((await proof.relay()).text()).rejects.toThrow();
    expect(proof.store.recordModelConflict).toHaveBeenCalledTimes(2);

    const steady = fixture();
    await (await steady.relay()).text();
    expect(steady.store.recordModelConflict).not.toHaveBeenCalled();
  });

  it("does not let the usage chunk turn a cut-off answer into a complete one", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(
          sse(
            chunk({ choices: [{ index: 0, delta: { content: "x" }, finish_reason: "length" }] }),
            chunk({
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 5, completion_tokens: 32 },
            }),
            "[DONE]",
          ),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });

    await expect((await proof.relay()).text()).rejects.toThrow();
    expect(settlement(proof.store)).toMatchObject({ status: "failed", outputTokens: 32 });
  });

  it("settles a bare error envelope in a stream as failed with the model it reported", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(sse(chunk({}), { error: { code: 502, message: "Provider disconnected" } }), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    });

    await expect((await proof.relay()).text()).rejects.toThrow();
    expect(settlement(proof.store)).toEqual({ status: "failed", observedModel: streamedModel });
  });

  it("settles a non-streamed HTTP 200 error envelope as failed and forwards nothing", async () => {
    const proof = fixture({
      body: { model: streamedModel, messages: [{ role: "user", content: "Say hi." }] },
      upstream: () =>
        Response.json({ error: { code: 502, message: "Provider returned error" }, user_id: "x" }),
    });

    const response = await proof.relay();
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
    expect(settlement(proof.store)).toEqual({ status: "failed" });
  });

  it("settles a malformed non-streamed body as unavailable", async () => {
    const proof = fixture({
      body: { model: streamedModel, messages: [{ role: "user", content: "Say hi." }] },
      upstream: () => Response.json({ choices: [] }),
    });

    expect((await proof.relay()).status).toBe(502);
    expect(settlement(proof.store)).toEqual({ status: "unavailable" });
  });

  it("neither checks nor records the upstream host, which may change", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(
          sse(
            chunk({ provider: "Host A" }),
            chunk({
              provider: "Host B",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 5, completion_tokens: 2 },
            }),
            "[DONE]",
          ),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });

    await expect((await proof.relay()).text()).resolves.toContain("data: [DONE]");
    expect(settlement(proof.store)).toEqual({
      status: "completed",
      observedModel: streamedModel,
      inputTokens: 5,
      outputTokens: 2,
    });
  });

  it("accepts and records a reported model other than the requested id", async () => {
    const requested = "deepseek/deepseek-chat";
    const proof = fixture({ model: requested });

    expect(await (await proof.relay()).text()).toBe(streamFixture.replace(/\n*$/, "\n\n"));
    expect(settlement(proof.store)).toMatchObject({
      status: "completed",
      observedModel: streamedModel,
    });
  });

  it("settles a stream that reports an error chunk as failed", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(
          sse(
            chunk({}),
            chunk({ error: { code: 502 }, choices: [{ index: 0, finish_reason: "error" }] }),
          ),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });

    await expect((await proof.relay()).text()).rejects.toThrow();
    expect(settlement(proof.store)).toEqual({
      status: "failed",
      observedModel: streamedModel,
    });
  });

  it("settles a stream without its terminator as unavailable", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(sse(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    });

    await expect((await proof.relay()).text()).rejects.toThrow();
    expect(settlement(proof.store)).toMatchObject({ status: "unavailable" });
  });

  it("keeps the identity it already accepted when the client cancels", async () => {
    const proof = fixture({
      upstream: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sse(chunk({}))));
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });

    const reader = (await proof.relay()).body!.getReader();
    await reader.read();
    await reader.cancel();

    expect(settlement(proof.store)).toEqual({
      status: "unavailable",
      observedModel: streamedModel,
    });
  });

  it("sends a settlement that carries a model once more when the call fails", async () => {
    const proof = fixture();
    proof.store.finish.mockRejectedValueOnce(new Error("Settlement call failed."));

    await expect((await proof.relay()).text()).resolves.toContain("data: [DONE]");
    expect(proof.store.finish).toHaveBeenCalledTimes(2);
    expect(proof.store.finish.mock.calls[1]?.[1]).toEqual(proof.store.finish.mock.calls[0]?.[1]);
    expect(proof.store.finish.mock.calls[0]?.[1]).toMatchObject({
      status: "completed",
      observedModel: streamedModel,
    });
  });

  it("does not repeat a refused settlement or one without a model", async () => {
    const refused = fixture();
    refused.store.finish.mockResolvedValue(false);
    await expect((await refused.relay()).text()).rejects.toThrow();
    expect(refused.store.finish).toHaveBeenCalledOnce();

    const withoutModel = fixture({
      upstream: () => new Response("{}", { headers: { "Content-Type": "application/json" } }),
    });
    withoutModel.store.finish.mockRejectedValue(new Error("Settlement call failed."));
    expect((await withoutModel.relay()).status).toBe(502);
    expect(withoutModel.store.finish).toHaveBeenCalledOnce();
  });

  it("settles a pinned provider's cancelled stream without an identity, as before", async () => {
    const model = "gpt-4.1-2025-04-14";
    const created = {
      type: "response.created",
      response: { model, status: "in_progress", system_fingerprint: "fp_fixture" },
    };
    const proof = fixture({
      model,
      providerId: "openai",
      url: openai.inferenceUrl,
      body: { model, input: "task", stream: true },
      upstream: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `event: response.created\ndata: ${JSON.stringify(created)}\n\n`,
                ),
              );
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });

    const reader = (await proof.relay()).body!.getReader();
    await reader.read();
    await reader.cancel();

    expect(settlement(proof.store)).toEqual({ status: "unavailable" });
  });

  it("refuses a URL of another provider on each provider's relay route", async () => {
    const onOpenAiRoute = fixture({ providerId: "openai" });
    expect((await onOpenAiRoute.relay()).status).toBe(403);

    const model = "gpt-4.1-2025-04-14";
    const onOpenRouterRoute = fixture({
      model,
      url: openai.inferenceUrl,
      body: { model, input: "task" },
    });
    expect((await onOpenRouterRoute.relay()).status).toBe(403);

    for (const proof of [onOpenAiRoute, onOpenRouterRoute]) {
      expect(proof.store.begin).not.toHaveBeenCalled();
      expect(proof.fetch).not.toHaveBeenCalled();
    }
  });
});
