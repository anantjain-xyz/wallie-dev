import { describe, expect, it, vi } from "vitest";

import {
  BENCHMARK_INFERENCE_PROVIDERS,
  UNSCOPED_BENCHMARK_INFERENCE_PROVIDER_ID,
} from "./inference-providers";
import {
  createBenchmarkInferenceRelayStore,
  relayBenchmarkInference,
  type BenchmarkInferenceRelayStore,
} from "./inference-relay";

// The relay uses only a connection of the provider it relays for.

const provider = BENCHMARK_INFERENCE_PROVIDERS.openai;
const model = "gpt-4.1-2025-04-14";
const requestId = "73500000-0000-4000-8000-000000000002";
const identity = { teamId: "team_fixture", projectId: "prj_fixture", sandboxId: "sbx_fixture" };

function permit(providerId?: string) {
  return {
    requestId,
    model,
    deadlineAt: new Date(Date.now() + 30_000).toISOString(),
    encryptedApiKey: "sealed-fixture",
    ...(providerId === undefined ? {} : { providerId }),
  };
}

function relayFixture(permitProvider?: string) {
  const store = {
    bind: vi.fn<BenchmarkInferenceRelayStore["bind"]>().mockResolvedValue(true),
    begin: vi.fn<BenchmarkInferenceRelayStore["begin"]>().mockResolvedValue(permit(permitProvider)),
    finish: vi.fn<BenchmarkInferenceRelayStore["finish"]>().mockResolvedValue(true),
    isOpen: vi.fn<BenchmarkInferenceRelayStore["isOpen"]>().mockResolvedValue(true),
    recordModelConflict: vi
      .fn<BenchmarkInferenceRelayStore["recordModelConflict"]>()
      .mockResolvedValue(true),
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ model, status: "completed" }));
  const decrypt = vi.fn<(value: string) => string>().mockReturnValue("provider-fixture");
  const relay = () =>
    relayBenchmarkInference(
      new Request(provider.inferenceUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer placeholder" },
        body: JSON.stringify({ model, input: "task" }),
      }),
      identity,
      { store, fetch, decrypt },
    );
  return { store, fetch, decrypt, relay };
}

describe("benchmark inference relay provider check", () => {
  it("relays with a connection of the target provider and its registry auth header", async () => {
    const proof = relayFixture(provider.providerId);

    expect((await proof.relay()).status).toBe(200);

    const [url, init] = proof.fetch.mock.calls[0] ?? [];
    expect(url).toBe(provider.inferenceUrl);
    expect(new Headers(init?.headers).get(provider.authHeader.name)).toBe(
      `${provider.authHeader.scheme} provider-fixture`,
    );
    expect(proof.decrypt).toHaveBeenCalledExactlyOnceWith("sealed-fixture");
  });

  it("treats a permit that names no provider as one for the provider that predates scoping", async () => {
    expect(UNSCOPED_BENCHMARK_INFERENCE_PROVIDER_ID).toBe(provider.providerId);
    const proof = relayFixture();

    expect((await proof.relay()).status).toBe(200);

    expect(proof.fetch).toHaveBeenCalledOnce();
    expect(proof.decrypt).toHaveBeenCalledExactlyOnceWith("sealed-fixture");
  });

  it.each(["fixture-provider", "OpenAI", ""])(
    "fails closed for a connection of provider %j without decrypting or sending the key",
    async (other) => {
      const proof = relayFixture(other);

      expect((await proof.relay()).status).toBe(403);

      expect(proof.fetch).not.toHaveBeenCalled();
      expect(proof.decrypt).not.toHaveBeenCalled();
      expect(proof.store.finish).toHaveBeenCalledExactlyOnceWith(
        requestId,
        { status: "failed" },
        expect.any(AbortSignal),
      );
    },
  );

  it("fails closed like a missing connection when the store grants no permit", async () => {
    const proof = relayFixture(provider.providerId);
    proof.store.begin.mockResolvedValueOnce(null);

    expect((await proof.relay()).status).toBe(403);
    expect(proof.fetch).not.toHaveBeenCalled();
    expect(proof.store.finish).not.toHaveBeenCalled();
  });
});

describe("benchmark inference relay store", () => {
  function storeReturning(data: unknown) {
    const calls: Array<{ name: string; args: unknown }> = [];
    const client = {
      rpc: (name: string, args: unknown) => {
        calls.push({ name, args });
        return { abortSignal: async () => ({ data, error: null }) };
      },
    } as unknown as Parameters<typeof createBenchmarkInferenceRelayStore>[0];
    return { calls, store: createBenchmarkInferenceRelayStore(client) };
  }
  const signal = new AbortController().signal;

  it("returns a permit that names its connection's provider", async () => {
    const granted = permit("openai");
    const { calls, store } = storeReturning(granted);
    await expect(store.begin(identity, "d".repeat(64), signal)).resolves.toEqual(granted);
    expect(calls).toEqual([
      {
        name: "begin_factory_benchmark_inference_request",
        args: {
          p_team_id: identity.teamId,
          p_project_id: identity.projectId,
          p_signed_sandbox_id: identity.sandboxId,
          p_request_digest: "d".repeat(64),
        },
      },
    ]);
  });

  it("returns no permit as null", async () => {
    await expect(storeReturning(null).store.begin(identity, "d".repeat(64), signal)).resolves.toBe(
      null,
    );
  });

  it("returns a permit from a database that predates provider scoping unchanged", async () => {
    const granted = permit();
    await expect(
      storeReturning(granted).store.begin(identity, "d".repeat(64), signal),
    ).resolves.toEqual(granted);
  });
});
