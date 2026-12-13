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
 * The exact profile models that can run the foreman, by agent provider. A
 * provider or model family is not enough: a profile is Foreman-capable only
 * when its model is listed here.
 *
 * - `codex`: every id has a pinned snapshot and standard rates in
 *   `foreman-openai.ts`; the OpenAI transport refuses any other model.
 * - `opencode`: OpenRouter models from the agent model catalog that serve JSON
 *   mode with a provider-enforced `max_tokens`. Each must be one exact
 *   `openrouter/<author>/<model>` id.
 *
 * Mirrors `internal.factory_workflow_foreman_models`, which gates enrollment
 * and ticket issue in the database: change both together, with a migration.
 * Activated profiles pin their model, so removing an id stops every workflow
 * whose Foreman profile uses it. The OpenCode recommendation in
 * `@/lib/agent-config/model-recommendations` must stay listed, so new
 * workspaces' default profiles can run the foreman.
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
  opencode: [
    "openrouter/anthropic/claude-opus-5.5",
    "openrouter/anthropic/claude-sonnet-5.5",
    "openrouter/openai/gpt-6.3-astra",
    "openrouter/openai/gpt-6.2-sol",
  ],
} as const satisfies Record<"codex" | "opencode", readonly string[]>;

const foremanModels: Readonly<Record<string, ReadonlySet<string>>> = {
  codex: new Set(FOREMAN_MODELS.codex),
  opencode: new Set(FOREMAN_MODELS.opencode),
};

const segment = "[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?";
// Exactly one author and one model slug: moving `~` aliases and nested
// provider paths cannot be priced or pinned to one model.
const openRouterModel = new RegExp(`^openrouter/(${segment}/${segment})$`);

/** The OpenRouter model id (`<author>/<model>`) for an OpenCode model reference, or null. */
export function openRouterForemanModelId(model: string): string | null {
  return openRouterModel.exec(model)?.[1] ?? null;
}

/** Whether `model` is a listed foreman model for the agent provider. */
export function isForemanModel(provider: string, model: string): boolean {
  return Object.hasOwn(foremanModels, provider) && foremanModels[provider].has(model);
}

export function foremanProviderRoute(agent: {
  provider: string;
  model: string;
}): ForemanProviderRoute | null {
  if (!isForemanModel(agent.provider, agent.model)) return null;
  if (agent.provider === "codex") return "openai";
  if (agent.provider === "opencode" && openRouterForemanModelId(agent.model)) return "openrouter";
  return null;
}

const foremanProviderNames = { codex: "Codex", opencode: "OpenCode + OpenRouter" } as const;

/**
 * Why a profile with this agent cannot run the foreman, or null when it can.
 * Shown beside the profile in the Foreman profile pickers.
 */
export function foremanProfileBlocker(agent: { provider: string; model: string }): string | null {
  if (!Object.hasOwn(foremanModels, agent.provider)) {
    return "agent provider not supported by the foreman";
  }
  return foremanProviderRoute(agent) ? null : "model not supported by the foreman";
}

/** One line per foreman provider naming its supported models, for picker help text. */
export function foremanSupportedModelsHelp(): string {
  return (Object.keys(FOREMAN_MODELS) as (keyof typeof FOREMAN_MODELS)[])
    .map((provider) => `${foremanProviderNames[provider]}: ${FOREMAN_MODELS[provider].join(", ")}`)
    .join(". ");
}
