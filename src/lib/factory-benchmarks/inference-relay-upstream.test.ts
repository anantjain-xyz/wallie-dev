import { describe, expect, it, vi } from "vitest";

import { relayBenchmarkInference, type BenchmarkInferenceRelayStore } from "./inference-relay";

// Exact-bytes pins for what the relay sends to the upstream provider.

const model = "gpt-4.1-2025-04-14";
const identity = { teamId: "team_fixture", projectId: "prj_fixture", sandboxId: "sbx_fixture" };

function relayFixture(upstream: Response, permitModel = model) {
  const store: BenchmarkInferenceRelayStore = {
    bind: vi.fn(async () => true),
    begin: vi.fn(async () => ({
      requestId: "73500000-0000-4000-8000-000000000001",
      model: permitModel,
      deadlineAt: new Date(Date.now() + 30_000).toISOString(),
      encryptedApiKey: "sealed-fixture",
      providerId: "openai",
    })),
    finish: vi.fn(async () => true),
    isOpen: vi.fn(async () => true),
    recordModelConflict: vi.fn(async () => true),
  };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(upstream);
  return {
    fetch,
    store,
    relay: (body: unknown) =>
      relayBenchmarkInference(
        new Request("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer placeholder" },
          body: JSON.stringify(body),
        }),
        identity,
        { store, fetch, decrypt: () => "provider-fixture" },
      ),
  };
}

function sentRequest(fetch: ReturnType<typeof relayFixture>["fetch"]) {
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  const { signal, ...rest } = init ?? {};
  expect(signal).toBeInstanceOf(AbortSignal);
  // Header entries keep their order in the pin.
  return { url, ...rest, headers: Object.entries(rest.headers ?? {}) };
}

describe("benchmark inference relay upstream request", () => {
  it("sends the exact non-streaming request", async () => {
    const proof = relayFixture(Response.json({ model, status: "completed" }));
    const response = await proof.relay({
      model,
      input: "task",
      store: true,
      prompt_cache_key: "local",
      reasoning: { effort: "high" },
    });
    expect(response.status).toBe(200);
    expect(sentRequest(proof.fetch)).toMatchInlineSnapshot(`
      {
        "body": "{"model":"gpt-4.1-2025-04-14","input":"task","reasoning":{"effort":"high"},"store":false}",
        "cache": "no-store",
        "headers": [
          [
            "Authorization",
            "Bearer provider-fixture",
          ],
          [
            "Content-Type",
            "application/json",
          ],
          [
            "Accept",
            "application/json",
          ],
        ],
        "method": "POST",
        "redirect": "error",
        "url": "https://api.openai.com/v1/responses",
      }
    `);
  });

  it("sends the exact streaming request", async () => {
    const terminal =
      "event: response.completed\ndata: " +
      JSON.stringify({ type: "response.completed", response: { model, status: "completed" } }) +
      "\n\n";
    const proof = relayFixture(
      new Response(terminal, { headers: { "Content-Type": "text/event-stream" } }),
    );
    const response = await proof.relay({ model, input: "task", stream: true });
    expect(await response.text()).toBe(terminal);
    expect(sentRequest(proof.fetch)).toMatchInlineSnapshot(`
      {
        "body": "{"model":"gpt-4.1-2025-04-14","input":"task","stream":true,"store":false}",
        "cache": "no-store",
        "headers": [
          [
            "Authorization",
            "Bearer provider-fixture",
          ],
          [
            "Content-Type",
            "application/json",
          ],
          [
            "Accept",
            "text/event-stream",
          ],
        ],
        "method": "POST",
        "redirect": "error",
        "url": "https://api.openai.com/v1/responses",
      }
    `);
  });

  it.each(["gpt-4.1", "o3-2025-04-16", "openai/gpt-4.1-2025-04-14"])(
    "rejects the undated or foreign model %s before reserving inference",
    async (requested) => {
      const proof = relayFixture(Response.json({}));
      expect((await proof.relay({ model: requested, input: "task" })).status).toBe(400);
      expect(proof.store.begin).not.toHaveBeenCalled();
      expect(proof.fetch).not.toHaveBeenCalled();
    },
  );

  it("treats a permit for an invalid model as unavailable", async () => {
    const proof = relayFixture(Response.json({}), "gpt-4.1");
    expect((await proof.relay({ model, input: "task" })).status).toBe(503);
    expect(proof.store.finish).not.toHaveBeenCalled();
    expect(proof.fetch).not.toHaveBeenCalled();
  });
});
