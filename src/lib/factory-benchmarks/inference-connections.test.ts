import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));

import { missingInferenceConnectionReason } from "@/features/factory-proposals/improvement-qualification-choices";

import {
  qualifiedBenchmarkInferenceConnection,
  readBenchmarkInferenceConnections,
} from "./inference-connections";
import {
  BENCHMARK_INFERENCE_PROVIDERS,
  QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
} from "./inference-providers";

const scope = {
  workspaceId: "61a00000-0000-4000-8000-000000000001",
  factoryId: "61a00000-0000-4000-8000-000000000002",
  actorUserId: "61a00000-0000-4000-8000-000000000003",
};
const signal = new AbortController().signal;

function client(respond: (providerId: string) => { data: unknown; error: unknown }) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    admin: {
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return { abortSignal: async () => respond(String(args.p_provider_id)) };
      },
    } as unknown as Parameters<typeof readBenchmarkInferenceConnections>[0],
  };
}

describe("benchmark inference connections loader", () => {
  it("reads one current connection per registered provider, keyed by provider", async () => {
    const { admin, calls } = client((providerId) => ({
      data: { id: `${providerId}-connection` },
      error: null,
    }));

    const result = await readBenchmarkInferenceConnections(admin, scope, signal);

    const providers = Object.values(BENCHMARK_INFERENCE_PROVIDERS);
    expect(result).toEqual({
      ok: true,
      connections: providers.map((provider) => ({
        provider,
        connection: { id: `${provider.providerId}-connection` },
      })),
    });
    expect(calls).toEqual(
      providers.map((provider) => ({
        name: "read_factory_benchmark_inference_connection",
        args: {
          p_workspace_id: scope.workspaceId,
          p_factory_id: scope.factoryId,
          p_actor_user_id: scope.actorUserId,
          p_provider_id: provider.providerId,
        },
      })),
    );
    // One provider is registered today.
    expect(result.ok && result.connections.map(({ provider }) => provider.displayName)).toEqual([
      "OpenAI",
    ]);
  });

  it("keeps a provider without a connection as a null entry", async () => {
    const { admin } = client(() => ({ data: null, error: null }));
    const result = await readBenchmarkInferenceConnections(admin, scope, signal);
    expect(result.ok && qualifiedBenchmarkInferenceConnection(result.connections)).toEqual({
      provider: QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
      connection: null,
    });
  });

  it("fails the list when a provider read fails", async () => {
    const { admin } = client(() => ({ data: null, error: { code: "42501", message: "denied" } }));
    await expect(readBenchmarkInferenceConnections(admin, scope, signal)).resolves.toEqual({
      ok: false,
      code: "42501",
    });
  });

  it("picks the qualified runner's provider entry", () => {
    const entry = { provider: QUALIFIED_BENCHMARK_INFERENCE_PROVIDER, connection: { id: "x" } };
    expect(qualifiedBenchmarkInferenceConnection([entry])).toBe(entry);
    expect(qualifiedBenchmarkInferenceConnection([])).toBeUndefined();
  });
});

describe("benchmark inference connection copy", () => {
  it("names the providers whose connection qualification can use", () => {
    expect(missingInferenceConnectionReason([QUALIFIED_BENCHMARK_INFERENCE_PROVIDER])).toBe(
      "Connect OpenAI benchmark inference in Benchmarks before running qualification.",
    );
    expect(
      missingInferenceConnectionReason([
        { displayName: "OpenAI" },
        { displayName: "Fixture" },
        { displayName: "Other" },
      ]),
    ).toBe(
      "Connect OpenAI, Fixture or Other benchmark inference in Benchmarks before running qualification.",
    );
  });
});
