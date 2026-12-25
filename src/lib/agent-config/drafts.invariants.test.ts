import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { resolveAgentConfigValue } from "@/features/onboarding/runtime-readiness";
import { loadWorkspaceAgentConfig } from "@/lib/agent-runner/workspace-config";

import {
  AGENT_PROVIDERS,
  modelMatchesProvider,
  normalizeAgentProviderName,
  type AgentProvider,
} from "./contracts";
import {
  agentConfigValueToDraft,
  applyAgentConfigDraftChange,
  draftFollowsRecommendedModel,
  pendingAgentProviderPersistValue,
  type AgentConfigDrafts,
} from "./drafts";
import { AGENT_MODEL_RECOMMENDATIONS } from "./model-recommendations";

type Admin = Parameters<typeof loadWorkspaceAgentConfig>[0];

/** The provider a run would use for this stored value, or null when the run would refuse it. */
async function runtimeProvider(stored: unknown): Promise<AgentProvider | null> {
  const query = {
    select: () => query,
    eq: () => query,
    in: async () => ({
      data: stored === undefined ? [] : [{ key: "agent_provider", value_json: stored }],
      error: null,
    }),
  };
  const admin = { from: () => query } as unknown as Admin;
  return loadWorkspaceAgentConfig(admin, "workspace").then(
    (config) => config.provider,
    () => null,
  );
}

const provider = fc.constantFrom(...AGENT_PROVIDERS);
const unset = fc.constantFrom("", undefined, null, 0, false, {}, []);
const storedProvider = fc.oneof(
  { weight: 3, arbitrary: unset },
  { weight: 3, arbitrary: provider },
  { weight: 1, arbitrary: fc.constantFrom("claude_code", " ", "  codex", "constructor", "gpt") },
  { weight: 1, arbitrary: fc.string() },
);
const drafts: fc.Arbitrary<AgentConfigDrafts> = fc.record(
  {
    agent_provider: provider,
    agent_model: fc.oneof(fc.string(), fc.constantFrom("gpt-5", "claude-opus-5", "auto", "a/b")),
    agent_effort: fc.constantFrom("low", "max"),
    concurrency_limit: fc.nat().map(String),
    max_retries: fc.nat().map(String),
    stall_timeout_ms: fc.nat().map(String),
  },
  { noNullPrototype: true },
);

describe("agent config drafts", () => {
  // Fix: bcd766c8 (#107)
  it("leaves the draft with a model of the chosen provider after every provider change", () => {
    const edit = fc.oneof(
      { weight: 2, arbitrary: fc.record({ key: fc.constant("agent_provider"), next: provider }) },
      {
        weight: 1,
        arbitrary: fc.record({
          key: fc.constantFrom("agent_model", "agent_effort", "max_retries"),
          next: fc.constantFrom("gpt-5", "claude-opus-5", "auto", "openrouter/a/b", "7"),
        }),
      },
    );
    fc.assert(
      fc.property(drafts, fc.array(edit, { minLength: 1, maxLength: 8 }), provider, (...input) => {
        const [initial, edits, last] = input;
        let current = initial;
        for (const { key, next } of [...edits, { key: "agent_provider", next: last }]) {
          const before = current;
          current = applyAgentConfigDraftChange(current, key as keyof AgentConfigDrafts, next);
          const reset = key === "agent_provider" ? { agent_model: current.agent_model } : {};
          expect(current).toEqual({ ...before, [key]: next, ...reset });
          if (key !== "agent_provider") continue;
          expect(
            modelMatchesProvider(next as AgentProvider, current.agent_model),
            `${next} with ${current.agent_model}`,
          ).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });

  // Fix: 42064fe5 (#373)
  it("shows the provider that runs use for every stored value that runs accept", async () => {
    await fc.assert(
      fc.asyncProperty(storedProvider, async (stored) => {
        const running = await runtimeProvider(stored);
        const settings = agentConfigValueToDraft("agent_provider", stored);
        const onboarding = resolveAgentConfigValue("agent_provider", { agent_provider: stored });
        // A value that runs refuse is shown as it is stored, never as a working provider.
        expect(normalizeAgentProviderName(settings)).toBe(running);
        expect(normalizeAgentProviderName(String(onboarding))).toBe(running);
      }),
      { numRuns: 500 },
    );
  });

  // Fix: 42064fe5 (#373)
  it("saves the shown provider when none is stored, and leaves a stored one alone", async () => {
    await fc.assert(
      fc.asyncProperty(storedProvider, async (stored) => {
        const saved = pendingAgentProviderPersistValue(
          stored,
          agentConfigValueToDraft("agent_provider", stored),
        );
        const isStored = typeof stored === "string" && stored !== "";
        expect(saved).toBe(isStored ? undefined : await runtimeProvider(stored));
      }),
      { numRuns: 300 },
    );
  });

  // Fix: 59078752 (#1248)
  it("treats a draft as following the recommendation exactly when no model is stored and it shows that provider's recommended one", () => {
    const recommended = Object.values(AGENT_MODEL_RECOMMENDATIONS).map(({ id }) => id);
    const model = fc.oneof(fc.constantFrom(...recommended), fc.string());
    fc.assert(
      fc.property(
        fc.option(fc.oneof(model, fc.constant(null)), { nil: undefined }),
        model,
        fc.constantFrom("", " ", "\t"),
        provider,
        (stored, shown, padding, chosen) => {
          const follows = draftFollowsRecommendedModel(stored, `${padding}${shown}`, chosen);
          const isRecommendation = shown.trim() === AGENT_MODEL_RECOMMENDATIONS[chosen].id;
          expect(follows).toBe(stored === undefined && isRecommendation);
        },
      ),
      { numRuns: 1_000 },
    );
  });
});
