import { describe, expect, it } from "vitest";

import {
  agentConfigValueToDraft,
  applyAgentConfigDraftChange,
  draftFollowsRecommendedModel,
  isMissingOrEmptyAgentProvider,
  parseAgentConfigDraft,
  pendingAgentProviderPersistValue,
} from "./drafts";

describe("agentConfigValueToDraft", () => {
  it("renders the stored stall timeout (ms) as minutes for the UI", () => {
    expect(agentConfigValueToDraft("stall_timeout_ms", 900_000)).toBe("15");
    expect(agentConfigValueToDraft("stall_timeout_ms", 30_000)).toBe("0.5");
    expect(agentConfigValueToDraft("stall_timeout_ms", 1_800_000)).toBe("30");
  });

  it("passes other keys through unchanged", () => {
    expect(agentConfigValueToDraft("concurrency_limit", 1)).toBe("1");
    expect(agentConfigValueToDraft("agent_model", "gpt-5.5")).toBe("gpt-5.5");
    expect(agentConfigValueToDraft("max_retries", undefined)).toBe("");
  });

  it("resolves missing and legacy-empty agent_provider values to Codex", () => {
    expect(agentConfigValueToDraft("agent_provider", undefined)).toBe("codex");
    expect(agentConfigValueToDraft("agent_provider", null)).toBe("codex");
    expect(agentConfigValueToDraft("agent_provider", "")).toBe("codex");
    expect(agentConfigValueToDraft("agent_provider", "   ")).toBe("   ");
    expect(agentConfigValueToDraft("agent_provider", "codex")).toBe("codex");
    expect(agentConfigValueToDraft("agent_provider", "claude-code")).toBe("claude-code");
    expect(agentConfigValueToDraft("agent_provider", "claude_code")).toBe("claude-code");
  });
});

describe("parseAgentConfigDraft — stall_timeout_ms", () => {
  it("parses a minutes draft into the stored millisecond value", () => {
    expect(parseAgentConfigDraft("stall_timeout_ms", "number", "15")).toEqual({
      ok: true,
      value: 900_000,
    });
    expect(parseAgentConfigDraft("stall_timeout_ms", "number", "0.5")).toEqual({
      ok: true,
      value: 30_000,
    });
  });

  it("round-trips a saved value back to the same minutes draft", () => {
    const parsed = parseAgentConfigDraft("stall_timeout_ms", "number", "15");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(agentConfigValueToDraft("stall_timeout_ms", parsed.value)).toBe("15");
    }
  });

  it("reports minute-framed range errors", () => {
    expect(parseAgentConfigDraft("stall_timeout_ms", "number", "0.1")).toEqual({
      ok: false,
      error: expect.stringContaining("at least 0.5 minutes"),
    });
    expect(parseAgentConfigDraft("stall_timeout_ms", "number", "60")).toEqual({
      ok: false,
      error: expect.stringContaining("at most 30 minutes"),
    });
  });

  it("rejects empty and non-numeric drafts", () => {
    expect(parseAgentConfigDraft("stall_timeout_ms", "number", "  ")).toEqual({
      ok: false,
      error: "Enter a number.",
    });
    expect(parseAgentConfigDraft("stall_timeout_ms", "number", "soon")).toEqual({
      ok: false,
      error: "Must be a number.",
    });
  });
});

describe("applyAgentConfigDraftChange", () => {
  it("pairs a provider change with the provider's recommended model", () => {
    const drafts = {
      agent_effort: "xhigh",
      agent_provider: "codex",
      agent_model: "gpt-5.6-sol",
      concurrency_limit: "1",
      stall_timeout_ms: "15",
      max_retries: "3",
      max_turns: "5",
    };
    expect(applyAgentConfigDraftChange(drafts, "agent_provider", "claude-code")).toMatchObject({
      agent_provider: "claude-code",
      agent_model: "claude-opus-5-5",
    });
    expect(applyAgentConfigDraftChange(drafts, "agent_provider", "cursor")).toMatchObject({
      agent_provider: "cursor",
      agent_model: "auto",
    });
    expect(applyAgentConfigDraftChange(drafts, "agent_provider", "opencode")).toMatchObject({
      agent_provider: "opencode",
      agent_model: "openrouter/anthropic/claude-opus-5.5",
    });
  });

  it("parses the recommended Cursor default and the catalog Auto id", () => {
    expect(parseAgentConfigDraft("agent_model", "select", "auto")).toEqual({
      ok: true,
      value: "auto",
    });
    expect(parseAgentConfigDraft("agent_model", "select", "auto-smart")).toEqual({
      ok: true,
      value: "auto-smart",
    });
  });
});

describe("pendingAgentProviderPersistValue", () => {
  it("returns Codex only for missing or legacy-empty stored providers", () => {
    expect(pendingAgentProviderPersistValue(undefined, "codex")).toBe("codex");
    expect(pendingAgentProviderPersistValue("", "codex")).toBe("codex");
    expect(pendingAgentProviderPersistValue("   ", "codex")).toBeUndefined();
    expect(pendingAgentProviderPersistValue("codex", "codex")).toBeUndefined();
    expect(pendingAgentProviderPersistValue("claude-code", "codex")).toBeUndefined();
  });

  it("persists a user-selected provider when the stored value is empty", () => {
    expect(pendingAgentProviderPersistValue("", "claude-code")).toBe("claude-code");
  });
});

describe("isMissingOrEmptyAgentProvider", () => {
  it("treats null, undefined, and empty strings as unset, not whitespace", () => {
    expect(isMissingOrEmptyAgentProvider(undefined)).toBe(true);
    expect(isMissingOrEmptyAgentProvider(null)).toBe(true);
    expect(isMissingOrEmptyAgentProvider("")).toBe(true);
    expect(isMissingOrEmptyAgentProvider("   ")).toBe(false);
    expect(isMissingOrEmptyAgentProvider("codex")).toBe(false);
  });
});

describe("draftFollowsRecommendedModel", () => {
  it("treats the recommended model as unchanged only while no model is saved", () => {
    expect(
      draftFollowsRecommendedModel(undefined, "openrouter/anthropic/claude-opus-5.5", "opencode"),
    ).toBe(true);
    expect(draftFollowsRecommendedModel(undefined, " gpt-6.3-astra ", "codex")).toBe(true);
    expect(draftFollowsRecommendedModel("gpt-6.3-astra", "gpt-6.3-astra", "codex")).toBe(false);
    expect(draftFollowsRecommendedModel(undefined, "gpt-6.2-sol", "codex")).toBe(false);
    expect(draftFollowsRecommendedModel(undefined, "gpt-6.3-astra", "opencode")).toBe(false);
  });
});
