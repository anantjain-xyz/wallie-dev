import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QUALIFIED_BENCHMARK_INFERENCE_PROVIDER } from "@/lib/factory-benchmarks/inference-providers";
import type { Database } from "@/lib/supabase/database.types";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  admin: vi.fn(),
  encrypt: vi.fn((value: string) => `sealed:${value.length}`),
  profile: {
    image: `vcr.vercel.com/example/managed@sha256:${"d".repeat(64)}`,
    codex: { cliVersion: "0.88.0", cliDigest: "c".repeat(64) },
    opencode: { cliVersion: "1.2.27", cliDigest: "e".repeat(64) },
  } as unknown,
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocks.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.admin }));
vi.mock("@/lib/secrets/crypto", () => ({ encryptSecretValue: mocks.encrypt }));
vi.mock("@/env/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/env/server")>()),
  parseServerEnv: () => ({ WALLIE_BENCHMARK_LIVE_IMAGE_PROFILE: mocks.profile }),
}));

import { GET, POST } from "./route";

const id = (part: number) => `61900000-0000-4000-8000-${String(part).padStart(12, "0")}`;
const workspaceId = id(1);
const factoryId = id(2);
const actorUserId = id(3);
const context = { params: Promise.resolve({ workspaceId, factoryId }) };
const endpoint = `https://factory.test/api/workspaces/${workspaceId}/factories/${factoryId}/benchmarks/inference-connection`;
const scope = {
  p_workspace_id: workspaceId,
  p_factory_id: factoryId,
  p_actor_user_id: actorUserId,
};
const apiKey = "sk-proj-synthetic_fixture-key-0123456789";
const connection = {
  id: id(4),
  sandboxConnectionRevision: id(5),
  profile: mocks.profile,
  createdAt: "2026-12-04T10:00:00.000Z",
};

function setup(fetchRpc: typeof fetch) {
  const supabase = createClient<Database>("https://factory.test", "reader", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.pathname).toBe("/rest/v1/factories");
        return Response.json({ id: factoryId });
      },
    },
  });
  const admin = createClient<Database>("https://factory.test", "writer", {
    auth: { persistSession: false },
    global: { fetch: fetchRpc },
  });
  mocks.access.mockResolvedValue({ ok: true, context: { user: { id: actorUserId }, supabase } });
  mocks.admin.mockReturnValue(admin);
}

function post(body: unknown) {
  return new Request(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function rpcBody(rpc: ReturnType<typeof vi.fn<typeof fetch>>, call = 0) {
  return JSON.parse(String(rpc.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;
}

describe("benchmark inference connection route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("connects the qualified provider when an older client names no provider", async () => {
    const rpc = vi.fn<typeof fetch>(async () =>
      Response.json({
        ...connection,
        providerId: QUALIFIED_BENCHMARK_INFERENCE_PROVIDER.providerId,
      }),
    );
    setup(rpc);

    const response = await POST(post({ action: "connect", apiKey }), context);

    expect(response.status).toBe(201);
    // The response shape is unchanged: the provider stays a storage fact.
    await expect(response.json()).resolves.toEqual({ connection });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "https://factory.test/rest/v1/rpc/configure_factory_benchmark_inference_connection",
      expect.objectContaining({ method: "POST" }),
    );
    expect(rpcBody(rpc)).toEqual({
      ...scope,
      p_encrypted_api_key: `sealed:${apiKey.length}`,
      p_profile: mocks.profile,
      p_provider_id: "openai",
    });
    expect(mocks.encrypt).toHaveBeenCalledExactlyOnceWith(apiKey);
  });

  it("connects an explicitly named registered provider", async () => {
    const rpc = vi.fn<typeof fetch>(async () => Response.json(connection));
    setup(rpc);

    const response = await POST(post({ action: "connect", provider: "openai", apiKey }), context);

    expect(response.status).toBe(201);
    expect(rpcBody(rpc).p_provider_id).toBe("openai");
  });

  it("connects OpenRouter with an OpenRouter key and refuses another provider's key", async () => {
    const rpc = vi.fn<typeof fetch>(async () => Response.json(connection));
    setup(rpc);
    const openRouterKey = "sk-or-v1-0123456789abcdef0123456789abcdef";

    const refused = await POST(
      post({ action: "connect", provider: "openrouter", apiKey }),
      context,
    );
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toEqual({
      error: "Provide a dedicated OpenRouter key or an exact connection revision.",
    });
    expect(rpc).not.toHaveBeenCalled();

    const response = await POST(
      post({ action: "connect", provider: "openrouter", apiKey: openRouterKey }),
      context,
    );
    expect(response.status).toBe(201);
    expect(rpcBody(rpc).p_provider_id).toBe("openrouter");
    expect(mocks.encrypt).toHaveBeenCalledExactlyOnceWith(openRouterKey);
  });

  it("reads the connection of the provider a query names", async () => {
    const rpc = vi.fn<typeof fetch>(async () => Response.json(null));
    setup(rpc);

    const response = await GET(new Request(`${endpoint}?provider=openrouter`), context);

    await expect(response.json()).resolves.toEqual({ connection: null });
    expect(rpcBody(rpc)).toEqual({ ...scope, p_provider_id: "openrouter" });
  });

  it.each(["deepseek", "google", ""])(
    "refuses to read the unregistered provider %j",
    async (provider) => {
      const rpc = vi.fn<typeof fetch>();
      setup(rpc);

      const response = await GET(new Request(`${endpoint}?provider=${provider}`), context);

      expect(response.status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each(["deepseek", "google", "OpenAI", "__proto__", "constructor", "", "x".repeat(65)])(
    "refuses the unregistered provider %j before encrypting or storing the key",
    async (provider) => {
      const rpc = vi.fn<typeof fetch>();
      setup(rpc);

      const response = await POST(post({ action: "connect", provider, apiKey }), context);

      expect(response.status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
      expect(mocks.encrypt).not.toHaveBeenCalled();
    },
  );

  it("checks the key against the provider's registry pattern and names the provider", async () => {
    const rpc = vi.fn<typeof fetch>();
    setup(rpc);
    const pattern = QUALIFIED_BENCHMARK_INFERENCE_PROVIDER.apiKeyPattern;
    const malformed = "sk-proj synthetic key with spaces";
    expect(pattern.test(malformed)).toBe(false);

    const response = await POST(post({ action: "connect", apiKey: malformed }), context);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: `Provide a dedicated ${QUALIFIED_BENCHMARK_INFERENCE_PROVIDER.displayName} key or an exact connection revision.`,
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });

  it("accepts a key that matches the registry pattern after trimming", async () => {
    const rpc = vi.fn<typeof fetch>(async () => Response.json(connection));
    setup(rpc);

    const response = await POST(post({ action: "connect", apiKey: `  ${apiKey}\n` }), context);

    expect(response.status).toBe(201);
    expect(mocks.encrypt).toHaveBeenCalledExactlyOnceWith(apiKey);
  });

  it("maps the database's unregistered provider refusal to a client error", async () => {
    const rpc = vi.fn<typeof fetch>(async () =>
      Response.json({ code: "22023", message: "private database diagnostic" }, { status: 400 }),
    );
    setup(rpc);

    const response = await POST(post({ action: "connect", apiKey }), context);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "The benchmark inference provider is unavailable.",
    });
  });

  it("reads the qualified provider's current connection by provider", async () => {
    const rpc = vi.fn<typeof fetch>(async () =>
      Response.json({ ...connection, providerId: "openai" }),
    );
    setup(rpc);

    const response = await GET(new Request(endpoint), context);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ connection });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "https://factory.test/rest/v1/rpc/read_factory_benchmark_inference_connection",
      expect.objectContaining({ method: "POST" }),
    );
    expect(rpcBody(rpc)).toEqual({ ...scope, p_provider_id: "openai" });
  });

  it("reads no connection as null", async () => {
    setup(vi.fn<typeof fetch>(async () => Response.json(null)));

    const response = await GET(new Request(endpoint), context);

    await expect(response.json()).resolves.toEqual({ connection: null });
  });

  it("revokes an exact revision regardless of provider", async () => {
    const rpc = vi.fn<typeof fetch>(async () => Response.json(true));
    setup(rpc);

    const response = await POST(post({ action: "revoke", connectionRevision: id(4) }), context);

    await expect(response.json()).resolves.toEqual({ revoked: true });
    expect(rpcBody(rpc)).toEqual({ ...scope, p_connection_revision: id(4) });
  });
});
