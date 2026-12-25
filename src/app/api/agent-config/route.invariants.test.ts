import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { ALLOWED_AGENT_CONFIG_KEYS, AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { AGENT_MODEL_RECOMMENDATIONS } from "@/lib/agent-config/model-recommendations";
import { loadWorkspaceAgentConfig } from "@/lib/agent-runner/workspace-config";

import { PATCH, POST } from "./route";

type Row = { key: string; value_json: unknown; workspace_id: string };
type Admin = Parameters<typeof loadWorkspaceAgentConfig>[0];
type Key = (typeof ALLOWED_AGENT_CONFIG_KEYS)[number];

const workspaceId = "00000000-0000-4000-8000-000000000001";

/** workspace_agent_config with only the calls the route and the run loader make. */
function configTable(rows: Row[] = []) {
  const writes: Row[] = [];
  const read = {
    select: () => read,
    eq: () => Object.assign(Promise.resolve({ data: rows, error: null }), read),
    in: async (_column: string, keys: string[]) => ({
      data: rows.filter(({ key }) => keys.includes(key)),
      error: null,
    }),
    upsert: async (next: Row[]) => {
      writes.push(...next);
      return { error: null };
    },
  };
  const admin = { from: () => read } as unknown as Admin;
  mocked.createSupabaseAdminClient.mockReturnValue(admin);
  return { admin, writes };
}

function request(method: string, body: unknown) {
  return new Request("http://localhost/api/agent-config", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method,
  });
}

beforeEach(() => {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: { workspace: { id: workspaceId } },
  });
});

const good = <T>(value: T) => ({ value: value as unknown, valid: true });
const bad = <T>(value: T) => ({ value: value as unknown, valid: false });
const limit = (min: number, max: number) =>
  fc.oneof(
    fc.integer({ min, max }).map(good),
    fc.constantFrom(min, max).map(good),
    fc.oneof(fc.integer({ max: min - 1 }), fc.integer({ min: max + 1 })).map(bad),
    fc.constantFrom(min + 0.5, max - 0.5, String(min)).map(bad),
  );
const nonsense = fc
  .oneof(
    fc.constantFrom(null, true, "", " ", "lol", "constructor"),
    // A random string or number could be a legal value of some setting.
    fc.jsonValue({ maxDepth: 1 }).filter((value) => !["number", "string"].includes(typeof value)),
  )
  .map(bad);
const modelName = fc.stringMatching(/^[a-z0-9]([a-z0-9._-]{0,20}[a-z0-9])?$/);
const settings: Record<Key, fc.Arbitrary<{ value: unknown; valid: boolean }>> = {
  concurrency_limit: limit(1, 20),
  stall_timeout_ms: limit(30_000, 1_800_000),
  max_retries: limit(0, 10),
  agent_provider: fc.oneof(
    fc.constantFrom(...AGENT_PROVIDERS).map(good),
    fc.constantFrom("anthropic_api", "Codex", "gpt-5", 7).map(bad),
  ),
  agent_model: fc.oneof(
    fc
      .constantFrom("gpt-5.5", "claude-opus-5-5[1m]", "auto-smart", "openrouter/~acme/model-latest")
      .map(good),
    fc
      .tuple(fc.constantFrom("gpt-", "claude-", "auto-", "acme/", "acme/~"), modelName)
      .map(([family, name]) => good(family + name)),
    fc
      .tuple(modelName, fc.constantFrom(" ", "A", "$", "\n", "~", "//", "["), modelName)
      .map(([left, wrong, right]) => bad(`gpt-${left}${wrong}${right}`)),
    fc.constantFrom("gpt 5", "gpt-5[1m]", "GPT-5", "acme/", `gpt-${"5".repeat(97)}`, 5).map(bad),
  ),
  agent_effort: fc.oneof(
    fc.constantFrom("low", "medium", "high", "xhigh", "max").map(good),
    fc.constantFrom("extreme", "HIGH", 3).map(bad),
  ),
};
const submitted = fc
  .uniqueArray(fc.constantFrom(...ALLOWED_AGENT_CONFIG_KEYS), { minLength: 1 })
  .chain((keys) =>
    fc.tuple(
      ...keys.map((key) =>
        fc
          .oneof({ weight: 6, arbitrary: settings[key] }, { weight: 1, arbitrary: nonsense })
          .map((entry) => ({ key, ...entry })),
      ),
    ),
  );

describe("agent-config route", () => {
  // Fix: 0cc10ef0 (#53)
  it("stores a submission only when every value is in its documented range, list or syntax, and runs then load it", async () => {
    await fc.assert(
      fc.asyncProperty(submitted, async (entries) => {
        const { writes } = configTable();
        const config = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
        const response = await POST(request("POST", { config, workspaceId }));
        if (entries.some(({ valid }) => !valid)) {
          expect(writes).toEqual([]);
          expect(response.status).toBe(400);
          return;
        }
        expect(response.status).toBe(200);
        expect(Object.fromEntries(writes.map((row) => [row.key, row.value_json]))).toEqual(config);
        const loaded = await loadWorkspaceAgentConfig(configTable(writes).admin, workspaceId);
        if ("agent_provider" in config) expect(loaded.provider).toBe(config.agent_provider);
        if ("agent_model" in config) expect(loaded.model).toBe(config.agent_model);
        if ("agent_effort" in config) expect(loaded.effort).toBe(config.agent_effort);
      }),
      { numRuns: 500 },
    );
  });

  // Fix: 59078752 (#1248)
  it("saves recommended defaults without ever writing a model", async () => {
    const saved = fc.record(
      {
        agent_provider: fc.constantFrom(...AGENT_PROVIDERS),
        agent_model: fc.constantFrom(
          ...Object.values(AGENT_MODEL_RECOMMENDATIONS).map(({ id }) => id),
        ),
        agent_effort: fc.constant("low"),
        concurrency_limit: fc.constant(4),
        max_retries: fc.constant(1),
        stall_timeout_ms: fc.constant(60_000),
      },
      { requiredKeys: [], noNullPrototype: true },
    );
    await fc.assert(
      fc.asyncProperty(
        saved,
        fc.option(fc.subarray([...ALLOWED_AGENT_CONFIG_KEYS]), { nil: undefined }),
        async (stored, skipKeys) => {
          const { writes } = configTable(
            Object.entries(stored).map(([key, value_json]) => ({
              key,
              value_json,
              workspace_id: workspaceId,
            })),
          );
          const response = await PATCH(request("PATCH", { skipKeys, workspaceId }));
          expect(response.status).toBe(200);
          expect(writes.map(({ key }) => key).sort()).toEqual(
            ALLOWED_AGENT_CONFIG_KEYS.filter(
              (key) => key !== "agent_model" && !(key in stored) && !skipKeys?.includes(key),
            ).sort(),
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
