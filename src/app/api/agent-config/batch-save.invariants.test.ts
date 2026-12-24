import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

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

import { ALLOWED_AGENT_CONFIG_KEYS, type AgentConfigKey } from "@/lib/agent-config/contracts";

import { POST } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

const VALID_VALUES: Record<AgentConfigKey, fc.Arbitrary<unknown>> = {
  agent_effort: fc.constantFrom("low", "medium", "high", "xhigh", "max"),
  agent_model: fc.constantFrom("claude-opus-4-8", "gpt-5.5", "composer-2", "openai/gpt-5.5"),
  agent_provider: fc.constantFrom("codex", "claude-code", "cursor", "opencode", "pi"),
  concurrency_limit: fc.integer({ max: 20, min: 1 }),
  max_retries: fc.integer({ max: 10, min: 0 }),
  stall_timeout_ms: fc.integer({ max: 1_800_000, min: 30_000 }),
};
const INVALID_VALUE = fc.constantFrom<unknown>(-1, 99_999_999, 1.5, "lol", "", null, [], {}, true);

const entriesArbitrary = fc
  .shuffledSubarray([...ALLOWED_AGENT_CONFIG_KEYS], { minLength: 1 })
  .chain((keys) =>
    fc.tuple(
      ...keys.map((key) =>
        fc.oneof(
          { arbitrary: VALID_VALUES[key].map((value) => ({ key, valid: true, value })), weight: 3 },
          { arbitrary: INVALID_VALUE.map((value) => ({ key, valid: false, value })), weight: 1 },
        ),
      ),
    ),
  );

type ConfigRow = { key: string; value_json: unknown; workspace_id: string };

describe("POST /api/agent-config", () => {
  // Fix: a4ca016a (#264)
  it("writes a batch in one statement when every entry is valid, and writes nothing when any is not", async () => {
    await fc.assert(
      fc.asyncProperty(entriesArbitrary, async (entries) => {
        const statements: { rows: ConfigRow[]; table: string }[] = [];
        mocked.createSupabaseAdminClient.mockReturnValue({
          from: (table: string) => ({
            upsert: async (rows: ConfigRow | ConfigRow[]) => {
              statements.push({ rows: [rows].flat(), table });
              return { error: null };
            },
          }),
        });
        mocked.requireWorkspaceAccessById.mockResolvedValue({
          context: { workspace: { id: WORKSPACE_ID } },
          ok: true,
        });

        const response = await POST(
          new Request("http://localhost/api/agent-config", {
            body: JSON.stringify({
              config: Object.fromEntries(entries.map(({ key, value }) => [key, value])),
              workspaceId: WORKSPACE_ID,
            }),
            method: "POST",
          }),
        );

        const invalidKeys = entries.filter(({ valid }) => !valid).map(({ key }) => key);
        if (invalidKeys.length > 0) {
          expect(statements).toEqual([]);
          expect(response.status).toBe(400);
          const body = (await response.json()) as { fieldErrors: Record<string, string> };
          expect(Object.keys(body.fieldErrors).sort()).toEqual([...invalidKeys].sort());
          return;
        }
        expect(response.status).toBe(200);
        expect(statements).toEqual([
          {
            rows: entries.map(({ key, value }) => ({
              key,
              value_json: value,
              workspace_id: WORKSPACE_ID,
            })),
            table: "workspace_agent_config",
          },
        ]);
      }),
      {
        // The bug report: a valid field followed by a refused one.
        examples: [
          [
            [
              { key: "agent_effort", valid: true, value: "low" },
              { key: "max_retries", valid: false, value: -1 },
            ],
          ],
        ],
        numRuns: 300,
      },
    );
  });
});
