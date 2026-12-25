import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { resolveAgentConfigValue } from "@/features/onboarding/runtime-readiness";
import { loadWorkspaceAgentConfig } from "@/lib/agent-runner/workspace-config";

import {
  AGENT_PROVIDERS,
  getRecommendedAgentConfigDefault,
  modelMatchesProvider,
  normalizeAgentProviderName,
  parseAgentConfigValue,
  parseOpenCodeModelId,
  type AgentProvider,
} from "./contracts";

const edge = fc.constantFrom(..."abcxyz0189");
/** A lowercase id part: letters, digits, dots, dashes and underscores, never at an end. */
const part = fc.oneof(
  edge,
  fc
    .tuple(edge, fc.array(fc.constantFrom(..."abcxyz0189._-"), { maxLength: 12 }), edge)
    .map(([first, middle, last]) => first + middle.join("") + last),
);
const segments = fc.array(part, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/"));
const slashedModel = fc.record({
  // The other families' prefixes must not decide who a slashed id belongs to.
  providerId: fc.oneof(
    fc.constantFrom("opencode", "openrouter", "claude-x", "gpt-x", "o1", "auto"),
    part,
  ),
  modelId: segments,
});

/** The id itself, or the id made exactly as long as the 100-character limit allows. */
const upToLimit = (model: string, atLimit: boolean) => (atLimit ? model.padEnd(100, "x") : model);
const accepted = (model: string) => parseAgentConfigValue("agent_model", model);

type Admin = Parameters<typeof loadWorkspaceAgentConfig>[0];

function adminWith(rows: { key: string; value_json: unknown }[]): Admin {
  const query = {
    select: () => query,
    eq: () => query,
    in: async () => ({ data: rows, error: null }),
  };
  return { from: () => query } as unknown as Admin;
}

/** What each provider's CLI can run, written from the providers' own naming. */
const familyOf: Record<AgentProvider, RegExp> = {
  codex: /^(?:gpt-|o\d)[^/]*$/,
  "claude-code": /^claude-[^/]*$/,
  cursor: /^(?:auto|composer|cursor)[^/]*$/,
  opencode: /^[^/]+\/.+$/,
  pi: /^[^/]+\/.+$/,
};

describe("agent config contracts", () => {
  // Fix: d6b794cd (#649)
  it("normalizes every string to null or a supported provider", () => {
    const inherited = Object.getOwnPropertyNames(Object.prototype);
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(...inherited),
          fc.constantFrom(...AGENT_PROVIDERS, "claude_code"),
          fc.string(),
        ),
        (name) => {
          const provider = normalizeAgentProviderName(name);
          const expected = AGENT_PROVIDERS.find((known) => known === name.replace("_", "-"));
          expect(provider).toBe(expected ?? null);
        },
      ),
      { numRuns: 500 },
    );
  });

  // Fix: bcd766c8 (#107)
  it.each(AGENT_PROVIDERS)(
    "gives a %s workspace without a saved model one of that provider's models",
    async (provider) => {
      const spellings = [provider, provider.replace("-", "_")].filter(normalizeAgentProviderName);
      for (const spelling of spellings) {
        for (const unset of [[], [{ key: "agent_model", value_json: null }]]) {
          const config = await loadWorkspaceAgentConfig(
            adminWith([{ key: "agent_provider", value_json: spelling }, ...unset]),
            "workspace",
          );
          expect(config).toMatchObject({
            provider,
            model: expect.stringMatching(familyOf[provider]),
          });
        }
      }
      expect(getRecommendedAgentConfigDefault("agent_model", provider)).toMatch(familyOf[provider]);
      for (const spelling of spellings) {
        const shown = resolveAgentConfigValue("agent_model", { agent_provider: spelling });
        expect(shown, "onboarding readiness").toMatch(familyOf[provider]);
      }
    },
  );

  // Fix: 181a4ac1 (#389)
  it("accepts auto and every well-formed lowercase auto-<suffix> model for Cursor", () => {
    fc.assert(
      fc.property(fc.option(part), fc.boolean(), (suffix, atLimit) => {
        const model = suffix === null ? "auto" : upToLimit(`auto-${suffix}`, atLimit);
        expect(accepted(model)).toEqual({ ok: true, value: model });
        expect(modelMatchesProvider("cursor", model)).toBe(true);
      }),
    );
  });

  // Fix: a1cdbea3 (#395)
  it("accepts every <provider>/<model segments> id of up to 100 characters for OpenCode and Pi, and for no other provider", () => {
    fc.assert(
      fc.property(slashedModel, fc.boolean(), ({ providerId, modelId }, atLimit) => {
        const model = upToLimit(`${providerId}/${modelId}`, atLimit);
        expect(accepted(model)).toEqual({ ok: true, value: model });
        expect(parseOpenCodeModelId(model)).toEqual({
          providerId,
          modelId: model.slice(providerId.length + 1),
        });
        expect(AGENT_PROVIDERS.filter((provider) => modelMatchesProvider(provider, model))).toEqual(
          ["opencode", "pi"],
        );
      }),
      { numRuns: 300 },
    );
  });

  // Fix: 4e9ee92a (#969)
  it("accepts an alias marker only at the start of the model part, and keeps it in the parsed id", () => {
    fc.assert(
      fc.property(slashedModel, part, fc.boolean(), ({ providerId, modelId }, last, atLimit) => {
        const alias = upToLimit(`${providerId}/~${modelId}`, atLimit);
        expect(accepted(alias)).toEqual({ ok: true, value: alias });
        expect(parseOpenCodeModelId(alias)).toEqual({
          providerId,
          modelId: alias.slice(providerId.length + 1),
        });
        expect(modelMatchesProvider("opencode", alias)).toBe(true);
        for (const misplaced of [
          `~${providerId}/${modelId}`,
          `${providerId}/~~${modelId}`,
          `${providerId}/${modelId}/~${last}`,
          `${providerId}/${modelId}~`,
          `${providerId}/~`,
          `~${last}`,
        ]) {
          expect(accepted(misplaced).ok, misplaced).toBe(false);
          expect(parseOpenCodeModelId(misplaced), misplaced).toBeNull();
        }
      }),
      { numRuns: 300 },
    );
  });
});
