import { describe, expect, it, vi } from "vitest";

import {
  OPENROUTER_MODELS_URL,
  readOpenRouterModels,
  refreshProviderModelCatalog,
} from "./provider-model-catalog-refresh";

const opus = {
  id: "anthropic/claude-opus-5.5",
  canonical_slug: "anthropic/claude-opus-5.5-20261101",
  name: "Anthropic: Claude Opus 5.5",
  context_length: 1_000_000,
  top_provider: { max_completion_tokens: 128_000 },
  pricing: { prompt: "0.000005", completion: "0.000025", web_search: "0.01", overrides: [] },
  supported_parameters: ["max_tokens", "response_format"],
};

function admin(token: string | null = "6e0c1a5e-0000-4000-8000-000000000001") {
  type Rpc = (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: null }>;
  const rpc = vi.fn<Rpc>(async (name) =>
    name === "claim_provider_model_catalog_refresh"
      ? { data: token, error: null }
      : { data: { listed: 1, delisted: 0 }, error: null },
  );
  return { client: { rpc } as never, rpc };
}

describe("readOpenRouterModels", () => {
  it("keeps display fields and stores ids as OpenCode model references", () => {
    expect(readOpenRouterModels({ data: [opus] })).toEqual([
      {
        model_id: "openrouter/anthropic/claude-opus-5.5",
        canonical_slug: "anthropic/claude-opus-5.5-20261101",
        name: "Anthropic: Claude Opus 5.5",
        context_length: 1_000_000,
        max_completion_tokens: 128_000,
        pricing: { prompt: "0.000005", completion: "0.000025" },
        supported_parameters: ["max_tokens", "response_format"],
      },
    ]);
  });

  it("skips variants, moving aliases and malformed entries without failing the list", () => {
    const rows = readOpenRouterModels({
      data: [
        { ...opus, id: "openai/gpt-6.3-astra:batch" },
        { ...opus, id: "~anthropic/claude-opus-latest" },
        { ...opus, id: "Anthropic/Claude" },
        { id: 42 },
        opus,
        opus,
      ],
    });
    expect(rows?.map(({ model_id }) => model_id)).toEqual(["openrouter/anthropic/claude-opus-5.5"]);
  });

  it("stores no pricing when a price is negative or missing, so the model is not foreman-capable", () => {
    const rows = readOpenRouterModels({
      data: [
        { ...opus, id: "openrouter/auto", pricing: { prompt: "-1", completion: "-1" } },
        { ...opus, id: "acme/unpriced", pricing: undefined, context_length: "big" },
      ],
    });
    expect(rows).toMatchObject([
      { model_id: "openrouter/openrouter/auto", pricing: null },
      { model_id: "openrouter/acme/unpriced", pricing: null, context_length: null },
    ]);
  });

  it("rejects an answer that is not a model list", () => {
    expect(readOpenRouterModels({ data: [] })).toBeNull();
    expect(readOpenRouterModels({ models: [opus] })).toBeNull();
    expect(readOpenRouterModels({ data: [{ id: "~x/y" }] })).toBeNull();
  });
});

describe("refreshProviderModelCatalog", () => {
  it("does not fetch when another runner holds the lease or the catalog is fresh", async () => {
    const { client, rpc } = admin(null);
    const fetcher = vi.fn();
    await expect(refreshProviderModelCatalog(client, { fetcher })).resolves.toEqual({
      status: "skipped",
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("fetches the public list without credentials and stores it under the lease", async () => {
    const { client, rpc } = admin();
    const fetcher = vi.fn(async () => Response.json({ data: [opus] }));
    await expect(refreshProviderModelCatalog(client, { fetcher })).resolves.toEqual({
      status: "refreshed",
      listed: 1,
      delisted: 0,
    });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(OPENROUTER_MODELS_URL);
    expect(init.redirect).toBe("manual");
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
    expect(rpc).toHaveBeenLastCalledWith("refresh_provider_model_catalog", {
      p_provider: "openrouter",
      p_lease_token: "6e0c1a5e-0000-4000-8000-000000000001",
      p_models: [expect.objectContaining({ model_id: "openrouter/anthropic/claude-opus-5.5" })],
    });
  });

  it.each([
    ["an error status", () => new Response("nope", { status: 503 })],
    [
      "an oversized body",
      () =>
        new Response("{}", {
          headers: { "content-type": "application/json", "content-length": String(9 << 20) },
        }),
    ],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://x" } })],
    ["HTML", () => new Response("<html></html>", { headers: { "content-type": "text/html" } })],
  ])("stores nothing after %s", async (_, answer) => {
    const { client, rpc } = admin();
    await expect(
      refreshProviderModelCatalog(client, { fetcher: vi.fn(async () => answer()) }),
    ).resolves.toEqual({ status: "failed", reason: "fetch" });
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("stores nothing when the list does not validate", async () => {
    const { client, rpc } = admin();
    const fetcher = vi.fn(async () => Response.json({ data: [{ id: "~a/b" }] }));
    await expect(refreshProviderModelCatalog(client, { fetcher })).resolves.toEqual({
      status: "failed",
      reason: "invalid",
    });
    expect(rpc).toHaveBeenCalledOnce();
  });
});
