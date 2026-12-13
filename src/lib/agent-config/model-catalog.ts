import {
  AGENT_MODEL_RECOMMENDATIONS,
  AGENT_MODEL_REVIEWED_ON as REVIEWED_ON,
  type AgentModelCatalogEntry,
} from "@/lib/agent-config/model-recommendations";
import type { AgentProvider } from "@/lib/sandbox/types";

/**
 * The full model catalog: the recommendations from `model-recommendations.ts`
 * plus the pickable alternatives. See that module for id syntax and review
 * rules.
 */
export type AgentProviderModelCatalog = {
  /** Pickable alternatives shown under the recommendation. Keep the list short. */
  alternatives: readonly AgentModelCatalogEntry[];
  recommended: AgentModelCatalogEntry;
};

/** Entries older than this many days fail `pnpm check:model-catalog`. */
export const AGENT_MODEL_REVIEW_MAX_AGE_DAYS = 90;

const openRouterAlternatives = [
  {
    id: "openrouter/openai/gpt-6.3-astra",
    label: "GPT-6.3 Astra (OpenRouter)",
    reviewedOn: REVIEWED_ON,
  },
  {
    id: "openrouter/anthropic/claude-sonnet-5.5",
    label: "Claude Sonnet 5.5 (OpenRouter)",
    reviewedOn: REVIEWED_ON,
  },
  {
    id: "openrouter/openai/gpt-6.2-sol",
    label: "GPT-6.2 Sol (OpenRouter)",
    reviewedOn: REVIEWED_ON,
  },
] as const satisfies readonly AgentModelCatalogEntry[];

/** Pickable alternatives shown under the recommendation. Keep each list short. */
const AGENT_MODEL_ALTERNATIVES: Record<AgentProvider, readonly AgentModelCatalogEntry[]> = {
  codex: [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", reviewedOn: REVIEWED_ON },
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", reviewedOn: REVIEWED_ON },
  ],
  "claude-code": [
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", reviewedOn: REVIEWED_ON },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", reviewedOn: REVIEWED_ON },
  ],
  cursor: [],
  opencode: openRouterAlternatives,
  pi: openRouterAlternatives,
};

/** Every catalog entry for a provider, recommendation first. */
export function agentModelCatalogEntries(provider: AgentProvider): AgentModelCatalogEntry[] {
  return [AGENT_MODEL_RECOMMENDATIONS[provider], ...AGENT_MODEL_ALTERNATIVES[provider]];
}

/** The whole catalog, by provider. */
export function agentModelCatalog(): Record<AgentProvider, AgentProviderModelCatalog> {
  const catalog = {} as Record<AgentProvider, AgentProviderModelCatalog>;
  for (const provider of Object.keys(AGENT_MODEL_RECOMMENDATIONS) as AgentProvider[]) {
    catalog[provider] = {
      alternatives: AGENT_MODEL_ALTERNATIVES[provider],
      recommended: AGENT_MODEL_RECOMMENDATIONS[provider],
    };
  }
  return catalog;
}

const MS_PER_DAY = 86_400_000;

export type AgentModelCatalogReviewIssue = {
  ageDays: number;
  id: string;
  provider: AgentProvider;
  reason: "future" | "invalid" | "stale";
  reviewedOn: string;
};

/**
 * Entries whose `reviewedOn` is not a real UTC date, lies in the future, or is
 * more than `maxAgeDays` before `now`. Pure so tests can pin `now`.
 */
export function agentModelCatalogReviewIssues(
  now: Date,
  catalog: Partial<Record<AgentProvider, AgentProviderModelCatalog>> = agentModelCatalog(),
  maxAgeDays: number = AGENT_MODEL_REVIEW_MAX_AGE_DAYS,
): AgentModelCatalogReviewIssue[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const issues: AgentModelCatalogReviewIssue[] = [];
  for (const [provider, { alternatives, recommended }] of Object.entries(catalog) as Array<
    [AgentProvider, AgentProviderModelCatalog]
  >) {
    for (const entry of [recommended, ...alternatives]) {
      const reviewed = Date.parse(`${entry.reviewedOn}T00:00:00Z`);
      const valid =
        /^\d{4}-\d{2}-\d{2}$/.test(entry.reviewedOn) &&
        Number.isFinite(reviewed) &&
        new Date(reviewed).toISOString().startsWith(entry.reviewedOn);
      const ageDays = valid ? Math.round((today - reviewed) / MS_PER_DAY) : Number.NaN;
      const reason = !valid
        ? "invalid"
        : ageDays < 0
          ? "future"
          : ageDays > maxAgeDays
            ? "stale"
            : null;
      if (reason) {
        issues.push({ ageDays, id: entry.id, provider, reason, reviewedOn: entry.reviewedOn });
      }
    }
  }
  return issues;
}
