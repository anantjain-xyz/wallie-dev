import { describe, expect, it } from "vitest";

import {
  AGENT_PROVIDERS,
  type AgentProvider,
  modelMatchesProvider,
  parseAgentConfigValue,
} from "./contracts";
import {
  AGENT_MODEL_CATALOG,
  AGENT_MODEL_REVIEW_MAX_AGE_DAYS,
  type AgentProviderModelCatalog,
  agentModelCatalogEntries,
  agentModelCatalogReviewIssues,
} from "./model-catalog";

const DAY_MS = 86_400_000;

function catalogReviewedOn(
  reviewedOn: string,
): Partial<Record<AgentProvider, AgentProviderModelCatalog>> {
  return {
    codex: {
      recommended: { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", reviewedOn },
      alternatives: [],
    },
  };
}

describe("AGENT_MODEL_CATALOG", () => {
  it("covers every provider with a recommendation", () => {
    expect(Object.keys(AGENT_MODEL_CATALOG).sort()).toEqual([...AGENT_PROVIDERS].sort());
  });

  it.each(AGENT_PROVIDERS)("lists only ids %s accepts, without duplicates", (provider) => {
    const ids = agentModelCatalogEntries(provider).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(modelMatchesProvider(provider, id), `${provider}: ${id}`).toBe(true);
      expect(parseAgentConfigValue("agent_model", id), `${provider}: ${id}`).toEqual({
        ok: true,
        value: id,
      });
    }
  });

  it("recommends OpenRouter models for OpenCode and Pi", () => {
    for (const provider of ["opencode", "pi"] as const) {
      for (const { id } of agentModelCatalogEntries(provider)) {
        expect(id.startsWith("openrouter/")).toBe(true);
      }
    }
  });
});

describe("agentModelCatalogReviewIssues", () => {
  // Deterministic: `now` is pinned relative to the entry date, so these cases
  // never drift with the calendar.
  const reviewedOn = "2026-12-12";
  const reviewed = Date.parse(`${reviewedOn}T00:00:00Z`);

  it("accepts an entry reviewed up to the maximum age", () => {
    const now = new Date(reviewed + AGENT_MODEL_REVIEW_MAX_AGE_DAYS * DAY_MS + 23 * 3_600_000);
    expect(agentModelCatalogReviewIssues(now, catalogReviewedOn(reviewedOn))).toEqual([]);
  });

  it("flags an entry one day past the maximum age", () => {
    const now = new Date(reviewed + (AGENT_MODEL_REVIEW_MAX_AGE_DAYS + 1) * DAY_MS);
    expect(agentModelCatalogReviewIssues(now, catalogReviewedOn(reviewedOn))).toEqual([
      {
        ageDays: AGENT_MODEL_REVIEW_MAX_AGE_DAYS + 1,
        id: "gpt-6.3-astra",
        provider: "codex",
        reason: "stale",
        reviewedOn,
      },
    ]);
  });

  it("flags review dates in the future or that are not real dates", () => {
    const now = new Date(reviewed);
    expect(
      agentModelCatalogReviewIssues(now, catalogReviewedOn("2026-12-13")).map(
        ({ reason }) => reason,
      ),
    ).toEqual(["future"]);
    expect(
      agentModelCatalogReviewIssues(now, catalogReviewedOn("2026-02-30")).map(
        ({ reason }) => reason,
      ),
    ).toEqual(["invalid"]);
    expect(
      agentModelCatalogReviewIssues(now, catalogReviewedOn("Dec 12 2026")).map(
        ({ reason }) => reason,
      ),
    ).toEqual(["invalid"]);
  });
});

describe("model catalog review guard", () => {
  // Intentionally uses the real clock: once any entry's `reviewedOn` is more
  // than AGENT_MODEL_REVIEW_MAX_AGE_DAYS old, CI fails on every branch until
  // someone re-checks the ids against the provider catalogs (for example
  // https://openrouter.ai/api/v1/models), updates stale ones, and bumps
  // `reviewedOn` in src/lib/agent-config/model-catalog.ts.
  it(`has no entry older than ${AGENT_MODEL_REVIEW_MAX_AGE_DAYS} days`, () => {
    const issues = agentModelCatalogReviewIssues(new Date()).map(
      ({ ageDays, id, provider, reason, reviewedOn }) =>
        `${provider} ${id}: ${reason} (reviewedOn ${reviewedOn}, ${ageDays} days old)`,
    );
    expect(
      issues,
      "Re-check these models, update stale ids, and bump reviewedOn in src/lib/agent-config/model-catalog.ts.",
    ).toEqual([]);
  });
});
