import { z } from "zod";

import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { isFactoryDefinitionText } from "@/lib/factory-definitions/text";

const id = z.string().uuid().toLowerCase();
const taskClassId = id.brand<"RoutingTaskClassId">();
const ruleId = id.brand<"ModelRoutingRuleId">();
const basisPoints = z.number().int().min(0).max(10_000);
/** The most task classes, and the most rules, one routing policy can hold. */
export const MAX_MODEL_ROUTING_ENTRIES = 100;

export const modelRoutingConfigurationSchema = z.strictObject({
  agentId: id,
  definitionRevisionId: id,
  experimentId: id,
  qualificationId: id,
  scorerRevisionId: id.optional(),
  modelKey: z
    .string()
    .max(200)
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?(?:\[1m\])?$/,
      "Use the provider and model ID from the qualification receipt.",
    ),
  harness: z.enum(AGENT_PROVIDERS),
  workerRuntime: z.enum(["node", "workerd"]),
});

export const modelRoutingConstraintsSchema = z.strictObject({
  qualityFloorBps: basisPoints,
  maxMeanCostUsd: z.number().finite().min(0).max(1_000_000).nullable(),
  maxLatencyMs: z.number().int().min(1).max(86_400_000).nullable(),
  minResolvedTrials: z.number().int().min(2).max(10_000),
  minConfidenceBps: basisPoints.nullable(),
});

const escalate = z.strictObject({ kind: z.literal("escalate") });
const fallback = z.strictObject({
  kind: z.literal("fallback"),
  configuration: modelRoutingConfigurationSchema,
});

export const routingTaskClassDetailsSchema = z.strictObject({
  // As long as a stage slug, so a per-stage class can name any stage.
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().trim().min(1).max(120).refine(isFactoryDefinitionText),
});
const taskClass = routingTaskClassDetailsSchema.extend({ id: taskClassId });

const rule = z.strictObject({
  id: ruleId,
  taskClassId,
  configuration: modelRoutingConfigurationSchema,
  constraints: modelRoutingConstraintsSchema,
  onUnavailable: z.discriminatedUnion("kind", [escalate, fallback]),
});

export type ModelRoutingConfiguration = z.infer<typeof modelRoutingConfigurationSchema>;
type RoutingFailure = z.infer<typeof rule>["onUnavailable"];

function sameConfiguration(
  primary: ModelRoutingConfiguration,
  alternative: ModelRoutingConfiguration,
): boolean {
  return (
    primary.agentId === alternative.agentId &&
    primary.definitionRevisionId === alternative.definitionRevisionId &&
    primary.modelKey === alternative.modelKey &&
    primary.harness === alternative.harness &&
    primary.workerRuntime === alternative.workerRuntime
  );
}

export function routingFailureAfterPromotion({
  configuration,
  previous,
}: {
  configuration: ModelRoutingConfiguration;
  previous: RoutingFailure | undefined;
}): RoutingFailure {
  if (previous?.kind === "fallback" && !sameConfiguration(configuration, previous.configuration)) {
    return previous;
  }
  return { kind: "escalate" };
}

/**
 * Policy format. Version 1 makes one decision per session, from the first
 * selected stage's slug. Version 2 makes one decision per stage: each stage is
 * routed by the rule whose task class slug equals the stage's slug.
 */
export const modelRoutingPolicySchema = z
  .strictObject({
    version: z.union([z.literal(1), z.literal(2)], {
      errorMap: () => ({ message: "Use routing policy version 1 or 2." }),
    }),
    taskClasses: z.array(taskClass).max(MAX_MODEL_ROUTING_ENTRIES),
    rules: z.array(rule).max(MAX_MODEL_ROUTING_ENTRIES),
    onUnmatched: z.discriminatedUnion("kind", [
      escalate,
      fallback.extend({ constraints: modelRoutingConstraintsSchema }),
    ]),
  })
  .superRefine((policy, context) => {
    const classIds = new Set<z.infer<typeof taskClassId>>();
    const classSlugs = new Set<string>();
    policy.taskClasses.forEach((entry, index) => {
      if (classIds.has(entry.id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["taskClasses", index, "id"],
          message: "Use each task class ID only once.",
        });
      }
      if (classSlugs.has(entry.slug)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["taskClasses", index, "slug"],
          message: "Use each task class slug only once.",
        });
      }
      classIds.add(entry.id);
      classSlugs.add(entry.slug);
    });

    const ruleIds = new Set<z.infer<typeof ruleId>>();
    const assignedClasses = new Set<z.infer<typeof taskClassId>>();
    policy.rules.forEach((entry, index) => {
      if (ruleIds.has(entry.id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rules", index, "id"],
          message: "Use each rule ID only once.",
        });
      }
      if (!classIds.has(entry.taskClassId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rules", index, "taskClassId"],
          message: "Choose a task class from this policy.",
        });
      } else if (assignedClasses.has(entry.taskClassId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rules", index, "taskClassId"],
          message: "Assign at most one rule to each task class.",
        });
      }
      if (
        entry.onUnavailable.kind === "fallback" &&
        sameConfiguration(entry.configuration, entry.onUnavailable.configuration)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rules", index, "onUnavailable", "configuration"],
          message: "Choose a fallback with a different execution configuration.",
        });
      }
      ruleIds.add(entry.id);
      assignedClasses.add(entry.taskClassId);
    });
  });

export type ModelRoutingPolicy = z.infer<typeof modelRoutingPolicySchema>;

/** Whether the policy decides per stage (version 2) rather than per session. */
export function isStageScopedRouting(
  policy: Pick<ModelRoutingPolicy, "version"> | null | undefined,
): boolean {
  return policy?.version === 2;
}

/**
 * The task class and rule that route a stage with this slug, matched exactly
 * as the database does: the class whose slug equals the stage slug, then that
 * class's rule. Null when no class or no rule matches.
 */
export function modelRoutingRuleForSlug(
  policy: Pick<ModelRoutingPolicy, "taskClasses" | "rules">,
  slug: string,
) {
  const taskClass = policy.taskClasses.find((entry) => entry.slug === slug);
  const routingRule = taskClass && policy.rules.find((entry) => entry.taskClassId === taskClass.id);
  return taskClass && routingRule ? { taskClass, rule: routingRule } : null;
}

/**
 * Version 2 authoring checks, which the compiler reports. The policy must
 * escalate unmatched stages, and every task class must name a stage of the
 * same definition, because a class that matches no stage slug can never route.
 * They live here rather than in the schema because the second needs the
 * stages, and the schema ships to pages that never author a policy.
 */
export function modelRoutingStageDiagnostics(
  policy: Pick<ModelRoutingPolicy, "version"> & {
    taskClasses: readonly { slug: string }[];
    onUnmatched?: { kind: string };
  },
  stages: readonly { slug: string }[],
): Array<{ path: Array<string | number>; message: string }> {
  if (!isStageScopedRouting(policy)) return [];
  const slugs = stages.map(({ slug }) => slug);
  const available = slugs.length ? slugs.map((slug) => `"${slug}"`).join(", ") : "none";
  return [
    ...(policy.onUnmatched && policy.onUnmatched.kind !== "escalate"
      ? [
          {
            path: ["onUnmatched", "kind"],
            message:
              "A per-stage policy (version 2) must escalate unmatched stages. A stage without a rule runs unrouted on the factory's agent.",
          },
        ]
      : []),
    ...policy.taskClasses.flatMap((entry, index) =>
      slugs.includes(entry.slug)
        ? []
        : [
            {
              path: ["taskClasses", index, "slug"],
              message: `Per-stage routing matches a task class to the stage with the same slug, and no stage uses "${entry.slug}". Use one of this definition's stage slugs: ${available}.`,
            },
          ],
    ),
  ];
}

export function modelRoutingTargets(policy: ModelRoutingPolicy): Array<{
  configuration: ModelRoutingConfiguration;
  path: Array<string | number>;
}> {
  const targets: ReturnType<typeof modelRoutingTargets> = [];
  policy.rules.forEach((entry, index) => {
    targets.push({ configuration: entry.configuration, path: ["rules", index, "configuration"] });
    if (entry.onUnavailable.kind === "fallback") {
      targets.push({
        configuration: entry.onUnavailable.configuration,
        path: ["rules", index, "onUnavailable", "configuration"],
      });
    }
  });
  if (policy.onUnmatched.kind === "fallback") {
    targets.push({
      configuration: policy.onUnmatched.configuration,
      path: ["onUnmatched", "configuration"],
    });
  }
  return targets;
}
