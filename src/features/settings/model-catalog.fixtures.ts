import type { ProviderModelCatalogEntry } from "@/lib/agent-config/provider-model-catalog";

export const catalogEntry = (
  id: string,
  overrides: Partial<ProviderModelCatalogEntry> = {},
): ProviderModelCatalogEntry => ({
  id: `openrouter/${id}`,
  name: id,
  contextLength: 200_000,
  inputPerMillion: 3,
  outputPerMillion: 15,
  foremanCapable: true,
  toolCalling: true,
  delisted: false,
  ...overrides,
});

/** Two models a bot can use, one that cannot call tools and one that OpenRouter removed. */
export const botModelCatalog = [
  catalogEntry("anthropic/claude-opus-5.5", {
    name: "Anthropic: Claude Opus 5.5",
    inputPerMillion: 5,
    outputPerMillion: 25,
  }),
  catalogEntry("openai/gpt-6.2-sol", { name: "OpenAI: GPT-6.2 Sol" }),
  catalogEntry("acme/chat-only", { toolCalling: false }),
  catalogEntry("acme/retired", { delisted: true }),
];
