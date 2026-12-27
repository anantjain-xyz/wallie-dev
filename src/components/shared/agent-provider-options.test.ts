import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AGENT_PROVIDER_SELECT_OPTIONS,
  AgentProviderLogo,
} from "@/components/shared/agent-provider-options";

describe("AGENT_PROVIDER_SELECT_OPTIONS", () => {
  it("exposes all supported providers in display order, OpenCode first", () => {
    expect(AGENT_PROVIDER_SELECT_OPTIONS.map((option) => option.value)).toEqual([
      "opencode",
      "codex",
      "claude-code",
      "cursor",
      "pi",
    ]);
    expect(AGENT_PROVIDER_SELECT_OPTIONS.map((option) => option.label)).toEqual([
      "OpenCode",
      "Codex",
      "Claude Code",
      "Cursor",
      "Pi",
    ]);
  });

  it("uses Cursor's official hexagonal mark", () => {
    const html = renderToStaticMarkup(AgentProviderLogo({ provider: "cursor" }));
    expect(html).toContain("466.383 137.073");
  });

  it("keeps brand colours by default and draws every mark in currentColor when monochrome", () => {
    expect(renderToStaticMarkup(AgentProviderLogo({ provider: "claude-code" }))).toContain(
      "color:#D97757",
    );
    expect(renderToStaticMarkup(AgentProviderLogo({ provider: "opencode" }))).toContain(
      "fill-[#CFCECD]",
    );
    for (const provider of ["claude-code", "opencode"] as const) {
      const html = renderToStaticMarkup(AgentProviderLogo({ monochrome: true, provider }));
      expect(html).not.toMatch(/#[0-9a-f]{6}/i);
    }
  });
});
