/**
 * Which inference API a foreman profile's own agent configuration selects.
 *
 * The foreman reuses the profile's agent model and its scoped credential
 * binding: a Codex profile calls the OpenAI Responses API with its bound OpenAI
 * key, and an OpenCode profile with an `openrouter/<author>/<model>` model calls
 * OpenRouter with its bound OpenRouter key. Keep this in step with
 * `internal.factory_workflow_foreman_provider_route` in the database.
 */
type ForemanProviderRoute = "openai" | "openrouter";

const segment = "[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?";
// Exactly one author and one model slug: moving `~` aliases and nested
// provider paths cannot be priced or pinned to one model.
const openRouterModel = new RegExp(`^openrouter/(${segment}/${segment})$`);

/** The OpenRouter model id (`<author>/<model>`) for an OpenCode model reference, or null. */
export function openRouterForemanModelId(model: string): string | null {
  return openRouterModel.exec(model)?.[1] ?? null;
}

export function foremanProviderRoute(agent: {
  provider: string;
  model: string;
}): ForemanProviderRoute | null {
  if (agent.provider === "codex") return agent.model.trim() ? "openai" : null;
  if (agent.provider === "opencode" && openRouterForemanModelId(agent.model)) return "openrouter";
  return null;
}
