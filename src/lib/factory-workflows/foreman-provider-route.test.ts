import { describe, expect, it } from "vitest";

import { foremanProviderRoute, openRouterForemanModelId } from "./foreman-provider-route";

describe("foreman provider route", () => {
  it.each([
    [{ provider: "codex", model: "gpt-5.5" }, "openai"],
    [{ provider: "opencode", model: "openrouter/anthropic/claude-opus-5.5" }, "openrouter"],
    [{ provider: "opencode", model: "openrouter/moonshotai/kimi-k2.5" }, "openrouter"],
  ] as const)("runs the foreman for %o through %s", (agent, route) => {
    expect(foremanProviderRoute(agent)).toBe(route);
  });

  it.each([
    { provider: "codex", model: " " },
    { provider: "claude-code", model: "claude-opus-5.5" },
    { provider: "cursor", model: "composer-2" },
    { provider: "pi", model: "openrouter/anthropic/claude-opus-5.5" },
    // OpenCode profiles need an OpenRouter key and one exact, priceable model.
    { provider: "opencode", model: "opencode/claude-opus-5.5" },
    { provider: "opencode", model: "anthropic/claude-opus-5.5" },
    { provider: "opencode", model: "openrouter/~anthropic/claude-opus-latest" },
    { provider: "opencode", model: "openrouter/anthropic" },
    { provider: "opencode", model: "openrouter/a/b/c" },
  ])("cannot run the foreman for %o", (agent) => {
    expect(foremanProviderRoute(agent)).toBeNull();
  });

  it("strips only the OpenCode provider segment", () => {
    expect(openRouterForemanModelId("openrouter/anthropic/claude-opus-5.5")).toBe(
      "anthropic/claude-opus-5.5",
    );
    expect(openRouterForemanModelId("openrouter/Anthropic/claude")).toBeNull();
  });
});
