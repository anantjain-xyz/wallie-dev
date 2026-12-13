import { describe, expect, it } from "vitest";

import { modelMatchesProvider } from "@/lib/agent-config/contracts";
import { AGENT_MODEL_RECOMMENDATIONS } from "@/lib/agent-config/model-recommendations";

import {
  FOREMAN_MODELS,
  FOREMAN_OPENROUTER_DENYLIST,
  foremanProfileBlocker,
  foremanProviderRoute,
  foremanSupportedModelsHelp,
  isForemanModel,
  openRouterForemanModelId,
} from "./foreman-provider-route";

describe("foreman provider route", () => {
  it.each([
    [{ provider: "codex", model: "gpt-5.5" }, "openai"],
    [{ provider: "codex", model: "gpt-5.4-mini-2026-03-17" }, "openai"],
    [{ provider: "codex", model: "gpt-6.3-astra" }, "openai"],
    [{ provider: "codex", model: "gpt-6.3-astra-2026-12-11" }, "openai"],
    [{ provider: "opencode", model: "openrouter/anthropic/claude-opus-5.5" }, "openrouter"],
    [{ provider: "opencode", model: "openrouter/openai/gpt-6.3-astra" }, "openrouter"],
    // Any exact OpenRouter model: live per-attempt pricing caps the spend.
    [{ provider: "opencode", model: "openrouter/moonshotai/kimi-k2.5" }, "openrouter"],
  ] as const)("runs the foreman for %o through %s", (agent, route) => {
    expect(foremanProviderRoute(agent)).toBe(route);
  });

  it.each([
    { provider: "codex", model: " " },
    // Codex models without a pinned foreman snapshot and rates.
    { provider: "codex", model: "gpt-6.2-sol" },
    { provider: "codex", model: "gpt-6.3-astra-2026-12-12" },
    { provider: "codex", model: "gpt-5.3-codex" },
    { provider: "codex", model: "gpt-5.5-pro" },
    { provider: "codex", model: "openrouter/anthropic/claude-opus-5.5" },
    { provider: "claude-code", model: "claude-opus-5.5" },
    { provider: "cursor", model: "composer-2" },
    { provider: "pi", model: "openrouter/anthropic/claude-opus-5.5" },
    // `:` variants cannot be priced as one model.
    { provider: "opencode", model: "openrouter/openai/gpt-6.3-astra:batch" },
    // OpenCode profiles need an OpenRouter key and one exact, priceable model.
    { provider: "opencode", model: "opencode/claude-opus-5.5" },
    { provider: "opencode", model: "anthropic/claude-opus-5.5" },
    { provider: "opencode", model: "openrouter/~anthropic/claude-opus-latest" },
    { provider: "opencode", model: "openrouter/anthropic" },
    { provider: "opencode", model: "openrouter/a/b/c" },
    { provider: "opencode", model: "gpt-5.5" },
    { provider: "toString", model: "gpt-5.5" },
  ])("cannot run the foreman for %o", (agent) => {
    expect(foremanProviderRoute(agent)).toBeNull();
    expect(isForemanModel(agent.provider, agent.model)).toBe(false);
  });

  it("strips only the OpenCode provider segment", () => {
    expect(openRouterForemanModelId("openrouter/anthropic/claude-opus-5.5")).toBe(
      "anthropic/claude-opus-5.5",
    );
    expect(openRouterForemanModelId("openrouter/Anthropic/claude")).toBeNull();
  });
});

describe("foreman model registry", () => {
  it.each(FOREMAN_MODELS.codex)("codex lists %s as a valid, routable profile model", (model) => {
    expect(modelMatchesProvider("codex", model)).toBe(true);
    expect(foremanProviderRoute({ provider: "codex", model })).toBe("openai");
  });

  it("lists no duplicates", () => {
    expect(new Set(FOREMAN_MODELS.codex).size).toBe(FOREMAN_MODELS.codex.length);
    expect(new Set(FOREMAN_OPENROUTER_DENYLIST).size).toBe(FOREMAN_OPENROUTER_DENYLIST.length);
  });

  it("denylists only exact OpenRouter model ids", () => {
    for (const model of FOREMAN_OPENROUTER_DENYLIST) {
      expect(openRouterForemanModelId(model)).not.toBeNull();
      expect(isForemanModel("opencode", model)).toBe(false);
    }
  });

  // New workspaces default to OpenCode on the recommended OpenRouter model, so
  // their foreman must work out of the box. Bumping the recommendation means
  // listing the new model here and in `internal.factory_workflow_foreman_models`.
  it("can run the foreman from the recommended OpenCode model", () => {
    expect(
      foremanProviderRoute({
        provider: "opencode",
        model: AGENT_MODEL_RECOMMENDATIONS.opencode.id,
      }),
    ).toBe("openrouter");
  });
});

describe("foreman profile blocker", () => {
  it.each([
    [{ provider: "codex", model: "gpt-6.3-astra" }, null],
    [{ provider: "opencode", model: "openrouter/anthropic/claude-opus-5.5" }, null],
    [{ provider: "codex", model: "gpt-5.3-codex" }, "model not supported by the foreman"],
    [
      { provider: "opencode", model: "opencode/claude-opus-5.5" },
      "model not supported by the foreman",
    ],
    [
      { provider: "claude-code", model: "claude-opus-5-5" },
      "agent provider not supported by the foreman",
    ],
    [
      { provider: "pi", model: "openrouter/anthropic/claude-opus-5.5" },
      "agent provider not supported by the foreman",
    ],
  ] as const)("explains whether %o can run the foreman", (agent, reason) => {
    expect(foremanProfileBlocker(agent)).toBe(reason);
  });

  it("names every Codex model and the OpenRouter rule in the picker help text", () => {
    const help = foremanSupportedModelsHelp();
    for (const model of FOREMAN_MODELS.codex) expect(help).toContain(model);
    expect(help).toContain(
      "any openrouter/<author>/<model> model whose endpoints enforce max_tokens",
    );
  });
});
