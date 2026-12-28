import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { BENCHMARK_INFERENCE_PROVIDERS } from "@/lib/factory-benchmarks/inference-providers";

import {
  isStageScopedRouting,
  modelRoutingConfigurationSchema,
  modelRoutingPolicySchema,
  modelRoutingStageDiagnostics,
  modelRoutingTargets,
  routingFailureAfterPromotion,
} from "./contracts";

const repairClass = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  slug: "bug-repair",
  name: "Bug repair",
};
const documentationClass = {
  id: "aaaaaaaa-0000-4000-8000-000000000002",
  slug: "documentation",
  name: "Documentation",
};
const configuration = {
  agentId: "aaaaaaaa-0000-4000-8000-000000000003",
  definitionRevisionId: "aaaaaaaa-0000-4000-8000-000000000004",
  experimentId: "aaaaaaaa-0000-4000-8000-000000000005",
  qualificationId: "aaaaaaaa-0000-4000-8000-000000000006",
  modelKey: "openai/gpt-5.6-sol-2026-11-01",
  harness: "codex",
  workerRuntime: "workerd",
};
const constraints = {
  qualityFloorBps: 8_000,
  maxMeanCostUsd: 0.01,
  maxLatencyMs: 20_000,
  minResolvedTrials: 12,
  minConfidenceBps: null,
};
const repairRule = {
  id: "aaaaaaaa-0000-4000-8000-000000000007",
  taskClassId: repairClass.id,
  configuration,
  constraints,
  onUnavailable: { kind: "escalate" },
};
const documentationRule = {
  ...repairRule,
  id: "aaaaaaaa-0000-4000-8000-000000000008",
  taskClassId: documentationClass.id,
};
const policy = {
  version: 1,
  taskClasses: [repairClass, documentationClass],
  rules: [documentationRule, repairRule],
  onUnmatched: { kind: "escalate" },
};

describe("model routing policy contract", () => {
  it("preserves rule order and stable identifiers through a JSON round trip", () => {
    const compiled = modelRoutingPolicySchema.parse({
      ...policy,
      taskClasses: [
        { ...repairClass, id: repairClass.id.toUpperCase(), name: "  Fix defects  " },
        documentationClass,
      ],
    });

    expect(modelRoutingPolicySchema.parse(JSON.parse(JSON.stringify(compiled)))).toEqual(compiled);
    expect(compiled.taskClasses[0]).toEqual({ ...repairClass, name: "Fix defects" });
    expect(compiled.rules.map(({ id }) => id)).toEqual([documentationRule.id, repairRule.id]);
  });

  it("rejects duplicate IDs and slugs and multiple rules for one class", () => {
    const result = modelRoutingPolicySchema.safeParse({
      ...policy,
      taskClasses: [repairClass, { ...repairClass, id: repairClass.id.toUpperCase() }],
      rules: [repairRule, { ...repairRule, id: repairRule.id.toUpperCase() }],
    });

    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ["taskClasses", 1, "id"],
      ["taskClasses", 1, "slug"],
      ["rules", 1, "id"],
      ["rules", 1, "taskClassId"],
    ]);
  });

  it("rejects a rule whose task class does not exist in the taxonomy", () => {
    const result = modelRoutingPolicySchema.safeParse({ ...policy, taskClasses: [repairClass] });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["rules", 0, "taskClassId"] }),
    ]);
  });

  it.each([
    ["qualityFloorBps", 10_001],
    ["maxMeanCostUsd", -0.01],
    ["maxLatencyMs", 0],
    ["minResolvedTrials", 1],
    ["minConfidenceBps", 0.5],
    ["maxMeanCostUsd", undefined],
  ])("rejects invalid or unspecified constraints at %s", (key, value) => {
    const result = modelRoutingPolicySchema.safeParse({
      ...policy,
      rules: [{ ...repairRule, constraints: { ...constraints, [key]: value } }],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["rules", 0, "constraints", key] }),
    ]);
  });

  it("preserves explicit nulls for unused constraints and requires unavailable behavior", () => {
    const withoutOptionalCeilings = {
      ...repairRule,
      constraints: { ...constraints, maxMeanCostUsd: null, maxLatencyMs: null },
    };
    const compiled = modelRoutingPolicySchema.parse({
      ...policy,
      rules: [withoutOptionalCeilings],
    });

    expect(compiled.rules).toEqual([withoutOptionalCeilings]);
    expect(modelRoutingPolicySchema.safeParse({ ...policy, onUnmatched: undefined }).success).toBe(
      false,
    );
    expect(
      modelRoutingPolicySchema.safeParse({
        ...policy,
        rules: [{ ...withoutOptionalCeilings, onUnavailable: undefined }],
      }).success,
    ).toBe(false);
  });

  it.each([
    "openai/gpt-4.1-2025-04-14",
    "openrouter/deepseek/deepseek-chat-v3.1",
    "openrouter/google/gemini-3.5-flash",
    // A saved key outside the benchmark provider registry still parses.
    "anthropic/claude-opus-4-1",
  ])("accepts the canonical model key %s everywhere a policy names one", (modelKey) => {
    const target = { ...configuration, modelKey, harness: "opencode" };
    // A rule and its fallback need different execution configurations.
    const fallback = { ...target, workerRuntime: "node" };
    const written = {
      ...policy,
      rules: [
        {
          ...repairRule,
          configuration: target,
          onUnavailable: { kind: "fallback", configuration: fallback },
        },
      ],
      onUnmatched: { kind: "fallback", configuration: target, constraints },
    };

    expect(modelRoutingPolicySchema.parse(written)).toEqual(written);
  });

  it.each(Object.values(BENCHMARK_INFERENCE_PROVIDERS))(
    "accepts every model key the benchmark registry accepts for $providerId",
    ({ providerId, modelIdPattern }) => {
      const key = fc
        .stringMatching(modelIdPattern, { size: "medium" })
        .map((model) => `${providerId}/${model}`)
        .filter((modelKey) => modelKey.length <= 200);
      fc.assert(
        fc.property(key, (modelKey) => {
          const result = modelRoutingConfigurationSchema.safeParse({ ...configuration, modelKey });
          expect(result.success).toBe(true);
        }),
      );
    },
  );

  it("accepts a model ID that contains a slash only when the benchmark registry does", () => {
    const segment = fc.string({
      unit: fc.constantFrom("a", "7", ".", "-", "_", "~", ":", "A", "/"),
      minLength: 1,
      maxLength: 4,
    });
    const providerId = fc.constantFrom(...Object.keys(BENCHMARK_INFERENCE_PROVIDERS), "deepseek");
    fc.assert(
      fc.property(providerId, segment, segment, (provider, vendor, model) => {
        const upstream = `${vendor}/${model}`;
        const registered = Object.values(BENCHMARK_INFERENCE_PROVIDERS).some(
          (entry) => entry.providerId === provider && entry.modelIdPattern.test(upstream),
        );
        const modelKey = `${provider}/${upstream}`;
        const result = modelRoutingConfigurationSchema.safeParse({ ...configuration, modelKey });
        expect(result.success).toBe(registered);
      }),
      { numRuns: 2_000 },
    );
  });

  it.each([
    "openrouter/deepseek/deepseek-chat-v3.1:free",
    "openrouter/~deepseek/deepseek-flash-latest",
    "openrouter/deepseek/deepseek-chat/extra",
    "openrouter/Deepseek/deepseek-chat-v3.1",
    "openai/deepseek/deepseek-chat-v3.1",
    "deepseek/deepseek/deepseek-chat-v3.1",
    `openrouter/deepseek/${"a".repeat(200)}`,
    "gpt-4.1-2025-04-14",
  ])("rejects %s, which no benchmark candidate can have", (modelKey) => {
    const result = modelRoutingConfigurationSchema.safeParse({ ...configuration, modelKey });

    expect(result.error?.issues.map(({ path }) => path)).toEqual([["modelKey"]]);
  });

  it.each([
    ["modelKey", "Friendly Model Name"],
    ["harness", "undefined-harness"],
    ["workerRuntime", "browser"],
    ["qualificationId", "recent probe"],
  ])("rejects an unsupported configuration at %s", (key, value) => {
    const result = modelRoutingPolicySchema.safeParse({
      ...policy,
      rules: [{ ...repairRule, configuration: { ...configuration, [key]: value } }],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["rules", 0, "configuration", key] }),
    ]);
  });

  it("rejects falling back to the same execution configuration under a different receipt", () => {
    const result = modelRoutingPolicySchema.safeParse({
      ...policy,
      rules: [
        {
          ...repairRule,
          onUnavailable: {
            kind: "fallback",
            configuration: {
              ...configuration,
              experimentId: "aaaaaaaa-0000-4000-8000-000000000009",
              qualificationId: "aaaaaaaa-0000-4000-8000-000000000010",
            },
          },
        },
      ],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["rules", 0, "onUnavailable", "configuration"] }),
    ]);
  });

  it("escalates after promotion to the previous fallback even when the evidence IDs differ", () => {
    const oldPolicy = modelRoutingPolicySchema.parse({
      ...policy,
      rules: [
        {
          ...repairRule,
          onUnavailable: {
            kind: "fallback",
            configuration: {
              ...configuration,
              workerRuntime: "node",
              scorerRevisionId: "aaaaaaaa-0000-4000-8000-000000000009",
            },
          },
        },
      ],
    });
    const [prior] = oldPolicy.rules;
    const promoted = modelRoutingConfigurationSchema.parse({
      ...configuration,
      workerRuntime: "node",
      experimentId: "aaaaaaaa-0000-4000-8000-000000000010",
      qualificationId: "aaaaaaaa-0000-4000-8000-000000000011",
      scorerRevisionId: "aaaaaaaa-0000-4000-8000-000000000012",
    });

    const updated = modelRoutingPolicySchema.parse({
      ...oldPolicy,
      rules: [
        {
          ...prior,
          configuration: promoted,
          onUnavailable: routingFailureAfterPromotion({
            configuration: promoted,
            previous: prior.onUnavailable,
          }),
        },
      ],
    });

    expect(updated.rules).toEqual([
      { ...prior, configuration: promoted, onUnavailable: { kind: "escalate" } },
    ]);
    expect(
      routingFailureAfterPromotion({
        configuration: prior.configuration,
        previous: prior.onUnavailable,
      }),
    ).toEqual(prior.onUnavailable);
  });

  it("supplies reference validation paths for primary, unavailable, and unmatched choices", () => {
    const fallback = {
      kind: "fallback",
      configuration: { ...configuration, workerRuntime: "node" },
    };
    const compiled = modelRoutingPolicySchema.parse({
      ...policy,
      rules: [{ ...repairRule, onUnavailable: fallback }],
      onUnmatched: { ...fallback, constraints },
    });

    expect(modelRoutingTargets(compiled)).toEqual([
      { configuration, path: ["rules", 0, "configuration"] },
      {
        configuration: fallback.configuration,
        path: ["rules", 0, "onUnavailable", "configuration"],
      },
      { configuration: fallback.configuration, path: ["onUnmatched", "configuration"] },
    ]);
  });
});

describe("per-stage (version 2) routing policy contract", () => {
  const planClass = { id: "aaaaaaaa-0000-4000-8000-000000000021", slug: "plan", name: "Plan" };
  const buildClass = { id: "aaaaaaaa-0000-4000-8000-000000000022", slug: "build", name: "Build" };
  const stagePolicy = {
    version: 2,
    taskClasses: [planClass, buildClass],
    rules: [
      { ...repairRule, id: "aaaaaaaa-0000-4000-8000-000000000023", taskClassId: planClass.id },
      {
        ...repairRule,
        id: "aaaaaaaa-0000-4000-8000-000000000024",
        taskClassId: buildClass.id,
        configuration: { ...configuration, modelKey: "anthropic/claude-opus-4-1" },
      },
    ],
    onUnmatched: { kind: "escalate" },
  };

  it("accepts version 2 and keeps version 1 policies byte-for-byte", () => {
    const compiled = modelRoutingPolicySchema.parse(stagePolicy);
    expect(compiled.version).toBe(2);
    expect(isStageScopedRouting(compiled)).toBe(true);

    const legacy = modelRoutingPolicySchema.parse(policy);
    expect(legacy).toEqual(policy);
    expect(isStageScopedRouting(legacy)).toBe(false);
    expect(isStageScopedRouting(undefined)).toBe(false);
  });

  it("accepts a task class slug as long as the longest stage slug", () => {
    const slug = "a".repeat(64);
    const taskClasses = [{ ...stagePolicy.taskClasses[0], slug }, stagePolicy.taskClasses[1]];
    expect(modelRoutingPolicySchema.safeParse({ ...stagePolicy, taskClasses }).success).toBe(true);
    expect(
      modelRoutingPolicySchema.safeParse({
        ...stagePolicy,
        taskClasses: [{ ...taskClasses[0], slug: `${slug}a` }, taskClasses[1]],
      }).success,
    ).toBe(false);
  });

  it("still accepts an unmatched fallback under version 1", () => {
    const onUnmatched = { kind: "fallback", configuration, constraints };
    expect(modelRoutingPolicySchema.parse({ ...policy, onUnmatched }).onUnmatched).toEqual(
      onUnmatched,
    );
  });

  it("requires version 2 to escalate unmatched stages", () => {
    const fallback = modelRoutingPolicySchema.parse({
      ...stagePolicy,
      onUnmatched: { kind: "fallback", configuration, constraints },
    });
    expect(modelRoutingStageDiagnostics(fallback, [{ slug: "plan" }, { slug: "build" }])).toEqual([
      {
        path: ["onUnmatched", "kind"],
        message: expect.stringContaining("must escalate unmatched stages"),
      },
    ]);
    expect(modelRoutingStageDiagnostics({ ...fallback, version: 1 }, [{ slug: "plan" }])).toEqual(
      [],
    );
  });

  it.each([0, 3, "2"])("rejects policy version %j", (version) => {
    expect(modelRoutingPolicySchema.safeParse({ ...policy, version }).error?.issues).toEqual([
      expect.objectContaining({ path: ["version"] }),
    ]);
  });

  it("names the available stage slugs when a version 2 class matches no stage", () => {
    const compiled = modelRoutingPolicySchema.parse(stagePolicy);
    const stages = [{ slug: "plan" }, { slug: "implement" }];
    expect(modelRoutingStageDiagnostics(compiled, stages)).toEqual([
      {
        path: ["taskClasses", 1, "slug"],
        message:
          'Per-stage routing matches a task class to the stage with the same slug, and no stage uses "build". Use one of this definition\'s stage slugs: "plan", "implement".',
      },
    ]);
    expect(modelRoutingStageDiagnostics(compiled, [{ slug: "plan" }, { slug: "build" }])).toEqual(
      [],
    );
    // Version 1 classes describe the first stage's slug and are never checked against stages.
    expect(modelRoutingStageDiagnostics(modelRoutingPolicySchema.parse(policy), stages)).toEqual(
      [],
    );
  });
});
