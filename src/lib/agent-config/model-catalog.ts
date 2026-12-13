import type { AgentProvider } from "@/lib/sandbox/types";

/**
 * The single source of truth for the models Wallie recommends per agent
 * provider. `RECOMMENDED_AGENT_MODELS` in `contracts.ts` derives from it, and a
 * workspace with no saved `agent_model` runs the provider's `recommended` id,
 * so bumping an entry moves those workspaces to the new model (and marks their
 * last sandbox capability check stale until it is re-run).
 *
 * `reviewedOn` is the UTC date (YYYY-MM-DD) someone last confirmed the id is
 * current and accepted by the provider's CLI. `pnpm check:model-catalog`,
 * run weekly by .github/workflows/model-catalog-review.yml, fails once any
 * entry is older than `AGENT_MODEL_REVIEW_MAX_AGE_DAYS`, so stale
 * recommendations surface in CI instead of in a user's first run.
 *
 * Id syntax per provider:
 * - `codex`: bare OpenAI ids (no `openai/` prefix).
 * - `claude-code`: native Anthropic ids (dashes, e.g. `claude-opus-5-5`).
 * - `cursor`: `auto` lets Cursor pick from the account's plan.
 * - `opencode` / `pi`: `<provider-id>/<model-id>`; `openrouter/…` needs the
 *   user's OpenRouter API key, saved under provider id `openrouter`.
 */
export type AgentModelCatalogEntry = {
  id: string;
  label: string;
  reviewedOn: string;
};

export type AgentProviderModelCatalog = {
  /** Pickable alternatives shown under the recommendation. Keep the list short. */
  alternatives: readonly AgentModelCatalogEntry[];
  recommended: AgentModelCatalogEntry;
};

/** Entries older than this many days fail `model-catalog.test.ts`. */
export const AGENT_MODEL_REVIEW_MAX_AGE_DAYS = 90;

const REVIEWED_ON = "2026-12-12";

const openRouterModels = {
  recommended: {
    id: "openrouter/anthropic/claude-opus-5.5",
    label: "Claude Opus 5.5 (OpenRouter)",
    reviewedOn: REVIEWED_ON,
  },
  alternatives: [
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
  ],
} as const satisfies AgentProviderModelCatalog;

export const AGENT_MODEL_CATALOG = {
  codex: {
    recommended: { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", reviewedOn: REVIEWED_ON },
    alternatives: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", reviewedOn: REVIEWED_ON },
      { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", reviewedOn: REVIEWED_ON },
    ],
  },
  "claude-code": {
    recommended: { id: "claude-opus-5-5", label: "Claude Opus 5.5", reviewedOn: REVIEWED_ON },
    alternatives: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", reviewedOn: REVIEWED_ON },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", reviewedOn: REVIEWED_ON },
    ],
  },
  cursor: {
    recommended: { id: "auto", label: "Auto", reviewedOn: REVIEWED_ON },
    alternatives: [],
  },
  opencode: openRouterModels,
  pi: openRouterModels,
} as const satisfies Record<AgentProvider, AgentProviderModelCatalog>;

/** Every catalog entry for a provider, recommendation first. */
export function agentModelCatalogEntries(provider: AgentProvider): AgentModelCatalogEntry[] {
  const catalog: AgentProviderModelCatalog = AGENT_MODEL_CATALOG[provider];
  return [catalog.recommended, ...catalog.alternatives];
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
  catalog: Partial<Record<AgentProvider, AgentProviderModelCatalog>> = AGENT_MODEL_CATALOG,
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
