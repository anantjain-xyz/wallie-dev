"use client";

import type { ReactNode } from "react";

import { primeProviderModelCatalogFixture } from "@/features/settings/model-catalog-picker";
import type { ProviderModelCatalogEntry } from "@/lib/agent-config/provider-model-catalog";

/** A small slice of OpenRouter's list, as `GET /api/model-catalog` returns it. */
export const fixtureModelCatalog: ProviderModelCatalogEntry[] = [
  ["anthropic/claude-opus-5.5", "Anthropic: Claude Opus 5.5", 1_000_000, 5, 25, true],
  ["anthropic/claude-sonnet-5.5", "Anthropic: Claude Sonnet 5.5", 1_000_000, 3, 15, true],
  ["google/gemini-3.5-pro", "Google: Gemini 3.5 Pro", 2_000_000, 2.5, 15, true],
  ["moonshotai/kimi-k2.5", "MoonshotAI: Kimi K2.5", 262_144, 0.6, 2.5, true],
  ["openai/gpt-6.2-sol", "OpenAI: GPT-6.2 Sol", 400_000, 1.25, 10, true],
  ["openai/gpt-6.3-astra", "OpenAI: GPT-6.3 Astra", 1_050_000, 8, 40, true],
  ["qwen/qwen4-coder", "Qwen: Qwen4 Coder", 262_144, 0.22, 0.95, true],
  ["acme/embed-only", "Acme: Embed only", 8192, 0.02, 0, false],
  ["acme/unpriced-preview", "Acme: Unpriced preview", null, null, null, false],
].map(([id, name, contextLength, input, output, foremanCapable]) => ({
  id: `openrouter/${id}`,
  name: name as string,
  contextLength: contextLength as number | null,
  inputPerMillion: input as number | null,
  outputPerMillion: output as number | null,
  foremanCapable: foremanCapable as boolean,
  // The fixture's foreman-capable models are the ones that call tools.
  toolCalling: foremanCapable as boolean,
  delisted: false,
}));

fixtureModelCatalog.push({
  id: "openrouter/acme/retired-model",
  name: "Acme: Retired model",
  contextLength: 128_000,
  inputPerMillion: 1,
  outputPerMillion: 2,
  foremanCapable: true,
  toolCalling: true,
  delisted: true,
});

/** Serve the fixture catalog to every model picker under it. */
export function FixtureModelCatalog({ children }: { children: ReactNode }) {
  primeProviderModelCatalogFixture(fixtureModelCatalog);
  return children;
}
