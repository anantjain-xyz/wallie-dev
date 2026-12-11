import { z } from "zod";

import { modelRoutingConfigurationSchema } from "./contracts";

const id = z.string().uuid().toLowerCase();
const target = z.enum(["primary", "rule_fallback"]);
const activationNumber = z.number().int().safe().positive();

export const routingOverrideSchema = z.strictObject({
  expectedActivationNumber: activationNumber,
  ruleId: id,
  target,
  reason: z.string().trim().min(1, "Enter a reason for the override.").max(500),
  /**
   * The routed stage the override applies to. Required under a per-stage
   * (version 2) policy and refused under version 1, whose override applies to
   * the whole session.
   */
  stageId: id.optional(),
});

export const routingOverrideOptionsSchema = z.strictObject({
  activationNumber,
  /** Present only under a per-stage (version 2) policy: each target overrides its own stage. */
  stageScoped: z.literal(true).optional(),
  targets: z.array(
    z.strictObject({
      stageId: id,
      ruleId: id,
      target,
      modelKey: modelRoutingConfigurationSchema.shape.modelKey,
      harness: modelRoutingConfigurationSchema.shape.harness,
      workerRuntime: modelRoutingConfigurationSchema.shape.workerRuntime,
      /** The benchmark configuration's definition revision: tells apart targets on one model. */
      definitionRevisionId: modelRoutingConfigurationSchema.shape.definitionRevisionId.optional(),
    }),
  ),
});

export type RoutingOverride = z.infer<typeof routingOverrideSchema>;
export type RoutingOverrideOptions = z.infer<typeof routingOverrideOptionsSchema>;
