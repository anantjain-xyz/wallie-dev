import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AGENT_PROVIDERS, RECOMMENDED_AGENT_CONFIG_DEFAULTS } from "@/lib/agent-config/contracts";

import { loadWorkspaceAgentConfig } from "./workspace-config";

type Admin = Parameters<typeof loadWorkspaceAgentConfig>[0];

function adminReturning(result: { data: unknown; error: unknown }): Admin {
  const query = {
    select: () => query,
    eq: () => query,
    in: async () => result,
  };
  return { from: () => query } as unknown as Admin;
}

const rows = fc
  .record(
    {
      agent_provider: fc.constantFrom(...AGENT_PROVIDERS),
      agent_model: fc.constantFrom("model-a", "model-b"),
      agent_effort: fc.constantFrom("low", "medium", "high"),
    },
    { requiredKeys: [], noNullPrototype: true },
  )
  .map((settings) => Object.entries(settings).map(([key, value_json]) => ({ key, value_json })));

const databaseError = fc.record(
  {
    message: fc.string(),
    code: fc.constantFrom("", "57014", "PGRST301", "08006"),
    details: fc.option(fc.string()),
    hint: fc.option(fc.string()),
  },
  { requiredKeys: ["message"] },
);

describe("loadWorkspaceAgentConfig", () => {
  // Fix: de94f57a (#558)
  it("rejects on every database error and uses defaults only for settings a successful read omits", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(databaseError),
        fc.option(rows),
        fc.uuid(),
        async (error, data, workspaceId) => {
          const loading = loadWorkspaceAgentConfig(adminReturning({ data, error }), workspaceId);
          if (error) {
            await expect(loading).rejects.toThrow("Failed to load workspace agent configuration.");
            return;
          }
          const config = await loading;
          const stored = new Map((data ?? []).map(({ key, value_json }) => [key, value_json]));
          expect(config.provider).toBe(
            stored.get("agent_provider") ?? RECOMMENDED_AGENT_CONFIG_DEFAULTS.agent_provider,
          );
          expect(config.effort).toBe(
            stored.get("agent_effort") ?? RECOMMENDED_AGENT_CONFIG_DEFAULTS.agent_effort,
          );
          if (stored.has("agent_model")) expect(config.model).toBe(stored.get("agent_model"));
          if (!stored.size)
            expect(config.model).toBe(RECOMMENDED_AGENT_CONFIG_DEFAULTS.agent_model);
        },
      ),
      { numRuns: 200 },
    );
  });
});
