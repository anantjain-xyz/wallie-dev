import type { AgentProvider } from "@/lib/sandbox/types";

/**
 * The single source of truth for the models Wallie recommends per agent
 * provider; `model-catalog.ts` adds the pickable alternatives.
 * `getRecommendedAgentModel` in `contracts.ts` reads it, and a workspace
 * with no saved `agent_model` runs the provider's recommended id, so bumping an entry moves those workspaces to the new model (and marks their
 * last sandbox capability check stale until it is re-run).
 *
 * `reviewedOn` is the UTC date (YYYY-MM-DD) someone last confirmed the id is
 * current and accepted by the provider's CLI. `pnpm check:model-catalog`,
 * run weekly by .github/workflows/model-catalog-review.yml, fails once any
 * entry is older than `AGENT_MODEL_REVIEW_MAX_AGE_DAYS` (`model-catalog.ts`), so stale
 * recommendations surface in CI instead of in a user's first run.
 *
 * New workspaces run the workflow foreman from their OpenCode profile, so the
 * `opencode` recommendation must stay an exact `openrouter/<author>/<model>` id
 * that is not in `FOREMAN_OPENROUTER_DENYLIST`
 * (`src/lib/factory-workflows/foreman-provider-route.ts`;
 * `foreman-provider-route.definitions.invariants.test.ts` fails otherwise). A Codex recommendation can
 * run the foreman only when it is in `FOREMAN_MODELS.codex` with a pinned rate.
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

/** The date the entries below were last reviewed; alternatives share it. */
export const AGENT_MODEL_REVIEWED_ON = "2026-12-12";

const openRouterRecommendation = {
  id: "openrouter/anthropic/claude-opus-5.5",
  label: "Claude Opus 5.5 (OpenRouter)",
  reviewedOn: AGENT_MODEL_REVIEWED_ON,
} as const satisfies AgentModelCatalogEntry;

/**
 * The recommended model per provider. Kept apart from the alternatives in
 * `model-catalog.ts` so bundles that only need `getRecommendedAgentModel` do
 * not ship the picker list.
 */
export const AGENT_MODEL_RECOMMENDATIONS = {
  codex: { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", reviewedOn: AGENT_MODEL_REVIEWED_ON },
  "claude-code": {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    reviewedOn: AGENT_MODEL_REVIEWED_ON,
  },
  cursor: { id: "auto", label: "Auto", reviewedOn: AGENT_MODEL_REVIEWED_ON },
  opencode: openRouterRecommendation,
  pi: openRouterRecommendation,
} as const satisfies Record<AgentProvider, AgentModelCatalogEntry>;
