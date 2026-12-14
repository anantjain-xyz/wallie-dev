/**
 * Which inference API a foreman profile's own agent configuration selects.
 *
 * The foreman reuses the profile's agent model and its scoped credential
 * binding: a Codex profile calls the OpenAI Responses API with its bound OpenAI
 * key, and an OpenCode profile with an `openrouter/<author>/<model>` model calls
 * OpenRouter with its bound OpenRouter key. Keep this in step with
 * `internal.is_factory_workflow_foreman_profile` in the database.
 */
type ForemanProviderRoute = "openai" | "openrouter";

/**
 * The exact Codex models that can run the foreman. Every id has a pinned
 * snapshot and standard rates in `foreman-openai.ts`; the OpenAI transport
 * refuses any other model, because OpenAI publishes no machine-readable prices.
 *
 * Mirrors `internal.factory_workflow_foreman_models`, which gates enrollment
 * and ticket issue in the database: change both together, with a migration.
 * Activated profiles pin their model, so removing an id stops every workflow
 * whose Foreman profile uses it.
 */
export const FOREMAN_MODELS = {
  codex: [
    "gpt-5.4-mini",
    "gpt-5.4-mini-2026-03-17",
    "gpt-5.5",
    "gpt-5.5-2026-04-23",
    "gpt-6.3-astra",
    "gpt-6.3-astra-2026-12-11",
  ],
} as const satisfies Record<"codex", readonly string[]>;

/**
 * OpenCode models that may not run the foreman although they have the exact
 * `openrouter/<author>/<model>` shape. Every other such model can: the
 * OpenRouter transport reads live endpoint prices on each attempt, blocks when
 * no endpoint enforces `max_tokens`, and caps routing with `max_price` and
 * `require_parameters`. Mirrors `internal.factory_workflow_foreman_model_denylist`;
 * change both together, with a migration.
 */
export const FOREMAN_OPENROUTER_DENYLIST: readonly string[] = [];

const codexForemanModels: ReadonlySet<string> = new Set(FOREMAN_MODELS.codex);
const openRouterDenylist: ReadonlySet<string> = new Set(FOREMAN_OPENROUTER_DENYLIST);

const segment = "[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?";
// Exactly one author and one model slug: moving `~` aliases, `:` variants and
// nested provider paths cannot be priced or pinned to one model. The database
// gate uses the same pattern.
const openRouterModel = new RegExp(`^openrouter/(${segment}/${segment})$`);

/** The OpenRouter model id (`<author>/<model>`) for an OpenCode model reference, or null. */
export function openRouterForemanModelId(model: string): string | null {
  return openRouterModel.exec(model)?.[1] ?? null;
}

/**
 * Whether `model` can run the foreman for the agent provider: an exact listed
 * Codex model, or an exact, non-denylisted `openrouter/<author>/<model>`
 * OpenCode model.
 */
export function isForemanModel(provider: string, model: string): boolean {
  if (provider === "codex") return codexForemanModels.has(model);
  if (provider === "opencode") {
    return openRouterForemanModelId(model) !== null && !openRouterDenylist.has(model);
  }
  return false;
}

export function foremanProviderRoute(agent: {
  provider: string;
  model: string;
}): ForemanProviderRoute | null {
  if (!isForemanModel(agent.provider, agent.model)) return null;
  return agent.provider === "codex" ? "openai" : "openrouter";
}

const foremanProviderNames = { codex: "Codex", opencode: "OpenCode + OpenRouter" } as const;

/**
 * Why a profile with this agent cannot run the foreman, or null when it can.
 * Shown beside the profile in the Foreman profile pickers.
 */
export function foremanProfileBlocker(agent: { provider: string; model: string }): string | null {
  if (agent.provider !== "codex" && agent.provider !== "opencode") {
    return "agent provider not supported by the foreman";
  }
  return foremanProviderRoute(agent) ? null : "model not supported by the foreman";
}

/** The supported foreman models by provider, for picker help text. */
export function foremanSupportedModelsHelp(): string {
  return [
    `${foremanProviderNames.codex}: ${FOREMAN_MODELS.codex.join(", ")}`,
    `${foremanProviderNames.opencode}: any openrouter/<author>/<model> model whose endpoints enforce max_tokens` +
      (FOREMAN_OPENROUTER_DENYLIST.length
        ? `, except ${FOREMAN_OPENROUTER_DENYLIST.join(", ")}`
        : ""),
  ].join(". ");
}
