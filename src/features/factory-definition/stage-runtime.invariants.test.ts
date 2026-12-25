import fc from "fast-check";
import { expect, it } from "vitest";

import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";
import { modelRoutingPolicySchema } from "@/lib/model-routing/contracts";

import { stageRuntimeRestriction, stageRuntimeRestrictionText } from "./stage-runtime";

const id = (group: number, index: number) =>
  `00000000-0000-4000-8000-${String(group * 1000 + index).padStart(12, "0")}`;
const agent: SerialFactoryDefinition["agent"] = {
  provider: "codex",
  model: "gpt-5.5",
  effort: null,
  stallTimeoutMs: 900_000,
  maxRetries: 3,
};
const rule = (index: number) => ({
  id: id(2, index),
  taskClassId: id(1, index),
  configuration: {
    agentId: id(3, 0),
    definitionRevisionId: id(3, 1),
    experimentId: id(3, 2),
    qualificationId: id(3, 3),
    modelKey: "openai/gpt-5.5",
    harness: "codex",
    workerRuntime: "node",
  },
  constraints: {
    qualityFloorBps: 8_000,
    minResolvedTrials: 5,
    maxMeanCostUsd: null,
    maxLatencyMs: null,
    minConfidenceBps: null,
  },
  onUnavailable: { kind: "escalate" },
});

/** Task classes, each with or without a rule, and at least one class of each sort. */
const classes = fc
  .uniqueArray(fc.stringMatching(/^[a-z]{3,8}(-[a-z0-9]{1,4})?$/), { minLength: 2, maxLength: 6 })
  .chain((slugs) =>
    fc
      .array(fc.boolean(), { minLength: slugs.length - 2, maxLength: slugs.length - 2 })
      .map((ruled) =>
        slugs.map((slug, index) => ({ slug, ruled: [true, false, ...ruled][index] })),
      ),
  );

// Fix: 57ca27dd (#1022)
it("says a stage is routed by a rule exactly when a per-stage policy has a rule for the class named after it", () => {
  fc.assert(
    fc.property(classes, fc.stringMatching(/^other-[a-z]{4,9}$/), (taskClasses, unclassified) => {
      const modelRouting = modelRoutingPolicySchema.parse({
        version: 2,
        taskClasses: taskClasses.map(({ slug }, index) => ({ id: id(1, index), slug, name: slug })),
        rules: taskClasses.flatMap(({ ruled }, index) => (ruled ? [rule(index)] : [])),
        onUnmatched: { kind: "escalate" },
      });
      const restriction = stageRuntimeRestriction({ agent, modelRouting });
      if (!restriction) throw new Error("A routing policy must restrict stage runtimes");
      for (const { slug, ruled } of [...taskClasses, { slug: unclassified, ruled: false }]) {
        const text = stageRuntimeRestrictionText(restriction, slug);
        expect(text.includes("This stage is routed by the rule"), slug).toBe(ruled);
        expect(text.includes("No rule routes this stage"), slug).toBe(!ruled);
        expect(text).toContain(`class ${slug}`);
      }
    }),
  );
});
