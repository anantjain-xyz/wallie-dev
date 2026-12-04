import { describe, expect, it } from "vitest";

import { modelRoutingPolicySchema } from "./contracts";
import { buildRoutingOverrideOptions } from "./reviewed-activation";

const fixtureId = (n: number) => `56300000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const configuration = {
  agentId: fixtureId(1),
  definitionRevisionId: fixtureId(2),
  experimentId: fixtureId(3),
  qualificationId: fixtureId(4),
  modelKey: "openai/gpt-5.4-2026-03-05",
  harness: "codex",
  workerRuntime: "node",
} as const;
const constraints = {
  qualityFloorBps: 8_000,
  maxMeanCostUsd: null,
  maxLatencyMs: null,
  minResolvedTrials: 5,
  minConfidenceBps: null,
};
const planClass = { id: fixtureId(10), slug: "plan", name: "Plan" };
const buildClass = { id: fixtureId(11), slug: "build", name: "Build" };
const planRule = {
  id: fixtureId(20),
  taskClassId: planClass.id,
  configuration,
  constraints,
  onUnavailable: { kind: "escalate" },
};
const buildRule = {
  ...planRule,
  id: fixtureId(21),
  taskClassId: buildClass.id,
  configuration: {
    ...configuration,
    modelKey: "anthropic/claude-opus-4-1",
    harness: "claude-code",
  },
};
const stages = [
  { id: fixtureId(30), slug: "plan" },
  { id: fixtureId(31), slug: "build" },
];
const reviewedTargets = [
  { ruleId: planRule.id, target: "primary", configuration: planRule.configuration },
  { ruleId: buildRule.id, target: "primary", configuration: buildRule.configuration },
];

function definition(version: 1 | 2) {
  return {
    stages,
    modelRouting: modelRoutingPolicySchema.parse({
      version,
      taskClasses: [planClass, buildClass],
      rules: [planRule, buildRule],
      onUnmatched: { kind: "escalate" },
    }),
  } as unknown as Parameters<typeof buildRoutingOverrideOptions>[0]["definition"];
}

describe("routing override options", () => {
  it("keeps the session-wide (version 1) options shape", () => {
    const options = buildRoutingOverrideOptions({
      definition: definition(1),
      activationNumber: 3,
      reviewedTargets,
    });
    expect(options).toStrictEqual({
      activationNumber: 3,
      targets: [
        {
          stageId: stages[0].id,
          ruleId: planRule.id,
          target: "primary",
          modelKey: configuration.modelKey,
          harness: "codex",
          workerRuntime: "node",
          // Additive: the definition revision tells apart two targets on one model.
          definitionRevisionId: configuration.definitionRevisionId,
        },
        {
          stageId: stages[1].id,
          ruleId: buildRule.id,
          target: "primary",
          modelKey: "anthropic/claude-opus-4-1",
          harness: "claude-code",
          workerRuntime: "node",
          // Additive: the definition revision tells apart two targets on one model.
          definitionRevisionId: configuration.definitionRevisionId,
        },
      ],
    });
  });

  it("marks per-stage (version 2) options so each target overrides its own stage", () => {
    const options = buildRoutingOverrideOptions({
      definition: definition(2),
      activationNumber: 3,
      reviewedTargets,
    });
    expect(options?.stageScoped).toBe(true);
    expect(options?.targets.map(({ stageId, ruleId }) => [stageId, ruleId])).toEqual([
      [stages[0].id, planRule.id],
      [stages[1].id, buildRule.id],
    ]);
  });

  it("offers only the canary stage while a canary runs", () => {
    const options = buildRoutingOverrideOptions({
      definition: definition(2),
      activationNumber: 3,
      reviewedTargets,
      taskClassSlug: "build",
    });
    expect(options?.targets.map(({ stageId }) => stageId)).toEqual([stages[1].id]);
  });
});
