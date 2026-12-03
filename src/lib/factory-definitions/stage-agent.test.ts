import { describe, expect, it } from "vitest";

import {
  factoryDefinitionRuntimes,
  hasStageAgentOverrides,
  nextFactoryStageId,
  resolveStageAgent,
} from "./stage-agent";

const definition = {
  agent: { provider: "claude-code", model: "claude-opus-4-8", effort: "high" },
  stages: [
    { id: "plan" },
    { id: "build", agent: { provider: "codex", model: "gpt-5.5", effort: null } },
    { id: "review" },
    { id: "ship", agent: { provider: "codex", model: "gpt-5.5", effort: "low" } },
  ],
} as const;

describe("stage runtime resolution", () => {
  it("uses the stage override, else the definition agent", () => {
    expect(resolveStageAgent(definition, "plan")).toEqual({
      provider: "claude-code",
      model: "claude-opus-4-8",
      effort: "high",
    });
    expect(resolveStageAgent(definition, "build")).toEqual({
      provider: "codex",
      model: "gpt-5.5",
      effort: null,
    });
    for (const stageId of [undefined, null, "missing"]) {
      expect(resolveStageAgent(definition, stageId)).toEqual(resolveStageAgent(definition, "plan"));
    }
    expect(resolveStageAgent({ agent: { provider: "cursor", model: "auto" } }, "plan")).toEqual({
      provider: "cursor",
      model: "auto",
      effort: null,
    });
  });

  it("lists each distinct provider and model once, definition agent first", () => {
    expect(factoryDefinitionRuntimes(definition)).toEqual([
      { provider: "claude-code", model: "claude-opus-4-8", stageIds: ["plan", "review"] },
      { provider: "codex", model: "gpt-5.5", stageIds: ["build", "ship"] },
    ]);
    const allOverridden = {
      ...definition,
      stages: definition.stages.filter(({ id }) => id === "build"),
    };
    expect(factoryDefinitionRuntimes(allOverridden)).toEqual([
      { provider: "claude-code", model: "claude-opus-4-8", stageIds: [] },
      { provider: "codex", model: "gpt-5.5", stageIds: ["build"] },
    ]);
    expect(hasStageAgentOverrides(definition)).toBe(true);
    expect(hasStageAgentOverrides({ stages: [{ id: "plan" }] })).toBe(false);
  });

  it("finds the stage an approval queues", () => {
    expect(nextFactoryStageId(definition, "plan")).toBe("build");
    expect(nextFactoryStageId(definition, "ship")).toBeNull();
    expect(nextFactoryStageId(definition, "missing")).toBeNull();
  });
});
