import { describe, expect, it } from "vitest";

import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";

import { stageRuntimeDiffValue } from "./semantic-diff";
import {
  capabilityRuntimeRows,
  initialStageRuntime,
  runtimeErrors,
  stageRuntimeRestriction,
  stageRuntimeRestrictionText,
  withStageRuntime,
} from "./stage-runtime";
import { validationField } from "./validation-fields";

const planId = "00000000-0000-4000-8000-000000000001";
const buildId = "00000000-0000-4000-8000-000000000002";
const reviewId = "00000000-0000-4000-8000-000000000003";
const agent: SerialFactoryDefinition["agent"] = {
  provider: "codex",
  model: "gpt-5.5",
  effort: "high",
  concurrencyLimit: 1,
  stallTimeoutMs: 900_000,
  maxRetries: 1,
  maxTurns: 5,
};
const stage = (id: string, name: string): SerialFactoryDefinition["stages"][number] => ({
  id,
  name,
  slug: name.toLowerCase(),
  description: "",
  promptTemplateMd: "",
  anyoneCanApprove: true,
  approverMemberIds: [],
});
const sonnet = { provider: "claude-code", model: "claude-sonnet-4-6", effort: null } as const;

describe("withStageRuntime", () => {
  it("adds a copy of the factory default and omits the key on return", () => {
    const plan = stage(planId, "Plan");
    const custom = withStageRuntime(plan, initialStageRuntime(agent));
    expect(custom.agent).toEqual({ provider: "codex", model: "gpt-5.5", effort: "high" });

    const reset = withStageRuntime(custom, undefined);
    expect(reset).toEqual(plan);
    expect(Object.hasOwn(reset, "agent")).toBe(false);
    expect(JSON.stringify(reset)).not.toContain("agent");
  });
});

describe("stageRuntimeRestriction", () => {
  it("explains routing first, then the single-harness bindings that are present", () => {
    expect(stageRuntimeRestriction({ agent })).toBeNull();
    const routing = stageRuntimeRestriction({
      agent,
      executionGrant: { id: planId, version: 1 },
      modelRouting: {} as NonNullable<SerialFactoryDefinition["modelRouting"]>,
    });
    expect(routing).toEqual({ kind: "routing" });
    expect(stageRuntimeRestrictionText(routing!)).toMatch(/can’t be combined with model routing/);
    // A per-stage policy names the class that routes the stage instead.
    const perStage = stageRuntimeRestriction({
      agent,
      modelRouting: {
        version: 2,
        taskClasses: [
          { id: planId, slug: "plan", name: "Plan" },
          { id: buildId, slug: "build", name: "Build" },
        ],
        rules: [{ taskClassId: buildId }],
      } as unknown as NonNullable<SerialFactoryDefinition["modelRouting"]>,
    });
    expect(perStage).toEqual({ kind: "routing", perStage: { ruledSlugs: ["build"] } });
    expect(stageRuntimeRestrictionText(perStage!, "build")).toBe(
      "Stage runtimes can’t be combined with model routing. This stage is routed by the rule for class build. Remove the routing policy to choose a fixed runtime instead.",
    );
    // A class without a rule, or no class at all, leaves the stage unrouted.
    for (const slug of ["plan", "review"]) {
      expect(stageRuntimeRestrictionText(perStage!, slug)).toBe(
        `Stage runtimes can’t be combined with model routing. No rule routes this stage (class ${slug}), so it runs unrouted on the factory default. Remove the routing policy to choose a fixed runtime instead.`,
      );
    }
    expect(stageRuntimeRestrictionText(routing!, "build")).toBe(
      "Stage runtimes can’t be combined with model routing. Remove the routing policy to choose a runtime for this stage.",
    );

    const harness = stageRuntimeRestriction({
      agent,
      credentialBindingId: planId,
      executionGrant: { id: planId, version: 1 },
      mcpBindings: [{ toolRevisionId: planId, operations: [] }],
    });
    expect(stageRuntimeRestrictionText(harness!)).toBe(
      "This factory uses a service credential, an execution grant and tool bindings, so this stage must use Codex. You can choose a different model.",
    );
    expect(stageRuntimeRestriction({ agent, mcpBindings: [] })).toBeNull();
  });
});

describe("runtimeErrors", () => {
  it("maps diagnostics to one runtime's controls", () => {
    const diagnostics = [
      { path: ["stages", 1, "agent", "provider"], message: "Use Codex." },
      { path: ["stages", 1, "agent", "model"], message: "Bad model." },
      { path: ["stages", 1, "agent", "model"], message: "Wrong prefix." },
      { path: ["stages", 1, "agent"], message: "Remove routing." },
      { path: ["stages", 1, "name"], message: "Name." },
      { path: ["stages", 0, "agent", "effort"], message: "Other stage." },
      { path: ["agent", "maxTurns"], message: "Not a runtime control." },
      { path: ["agent", "effort"], message: "Factory effort." },
    ];
    expect(runtimeErrors(diagnostics, ["stages", 1, "agent"])).toEqual({
      provider: "Use Codex.",
      model: "Bad model. Wrong prefix.",
      runtime: "Remove routing.",
    });
    expect(runtimeErrors(diagnostics, ["agent"])).toEqual({ effort: "Factory effort." });
  });
});

describe("validationField", () => {
  const source = {
    stages: [stage(planId, "Plan"), { ...stage(buildId, "Build"), agent: sonnet }],
  } as SerialFactoryDefinition;

  it("links stage runtime diagnostics to the stage's runtime controls", () => {
    expect(validationField(["stages", 1, "agent", "model"], source)).toEqual({
      label: "Build · Model",
      id: "definition-field-stages-1-agent-model",
      fallback: "definition-field-stages-1-agent",
    });
    expect(validationField(["stages", 1, "agent"], source)).toEqual({
      label: "Build · Runtime",
      id: "definition-field-stages-1-agent",
    });
    // Without its own runtime the stage shows only the choice.
    expect(validationField(["stages", 0, "agent", "provider"], source)).toEqual({
      label: "Plan · Runtime",
      id: "definition-field-stages-0-agent-default",
    });
  });
});

describe("capabilityRuntimeRows", () => {
  it("keeps a single row when no stage has its own runtime", () => {
    const rows = capabilityRuntimeRows({
      agent,
      stages: [stage(planId, "Plan"), stage(buildId, "Build")],
    });
    expect(rows).toEqual([
      {
        key: "codex:gpt-5.5",
        provider: "codex",
        model: "gpt-5.5",
        label: "Codex · gpt-5.5",
        usage: "Factory default · Plan, Build",
      },
    ]);
  });

  it("lists each distinct runtime with the stages that use it", () => {
    const rows = capabilityRuntimeRows({
      agent,
      stages: [
        { ...stage(planId, "Plan"), agent: sonnet },
        { ...stage(buildId, "Build"), agent: { ...sonnet, effort: "low" } },
        {
          ...stage(reviewId, "Review"),
          agent: { provider: "codex", model: "gpt-5.4", effort: null },
        },
      ],
    });
    expect(rows.map(({ label, usage }) => [label, usage])).toEqual([
      ["Codex · gpt-5.5", "Factory default · no stages use it"],
      ["Claude Code · claude-sonnet-4-6", "Plan, Build"],
      ["Codex · gpt-5.4", "Review"],
    ]);
  });
});

describe("stageRuntimeDiffValue", () => {
  it("reads an absent stage runtime as the factory default", () => {
    expect(stageRuntimeDiffValue("Stage agent provider", null)).toBe("Factory default");
    expect(stageRuntimeDiffValue("Stage agent provider", "claude-code")).toBe("Claude Code");
    expect(stageRuntimeDiffValue("Stage agent model", null)).toBe("Factory default");
    expect(stageRuntimeDiffValue("Stage agent model", "gpt-5.5")).toBe("gpt-5.5");
    expect(stageRuntimeDiffValue("Stage agent effort", "xhigh")).toBe("Extra high");
    expect(stageRuntimeDiffValue("Stage agent effort", null)).toBe("Default");
    expect(stageRuntimeDiffValue("Agent provider", null)).toBeNull();
  });
});
