import { z } from "zod/v4";

import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import { workflowNodeIdSchema } from "@/lib/factory-definitions/workflow-schema";

import { workflowDelegationRequestSchema } from "./delegation-request";
import { workflowRouteProposalSchema } from "./route-decision";

export const MAX_FOREMAN_PLAN_BYTES = 24 * 1024;

const routeCommandSchema = z.strictObject({
  kind: z.literal("route"),
  decision: workflowRouteProposalSchema.shape.decision,
});
const delegateCommandSchema = z.strictObject({
  kind: z.literal("delegate"),
  targetNodeId: z.string().refine((id) => workflowNodeIdSchema.safeParse(id).success),
  ...workflowDelegationRequestSchema.shape,
});
const readChildCommandSchema = z.strictObject({
  kind: z.literal("read_child"),
  childRef: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/),
});
const foremanPlanSchema = z.strictObject({
  version: z.literal(1),
  commands: z.union([
    z.tuple([routeCommandSchema]),
    z.tuple([
      routeCommandSchema,
      z.discriminatedUnion("kind", [delegateCommandSchema, readChildCommandSchema]),
    ]),
  ]),
});

export type ForemanPlan = z.output<typeof foremanPlanSchema>;

export function parseForemanPlan(source: string) {
  if (
    source.length > MAX_FOREMAN_PLAN_BYTES ||
    new TextEncoder().encode(source).byteLength > MAX_FOREMAN_PLAN_BYTES
  ) {
    return { status: "blocked", code: "plan_too_large" } as const;
  }
  const decoded = parseFactoryDefinitionJson(source);
  const parsed = foremanPlanSchema.safeParse(decoded.ok ? decoded.value : null);
  if (!parsed.success) return { status: "blocked", code: "invalid_plan" } as const;
  const [route, next] = parsed.data.commands;
  if (
    next?.kind === "delegate" &&
    (route.decision.kind !== "choose" || route.decision.destinationNodeId !== next.targetNodeId)
  ) {
    return { status: "blocked", code: "inconsistent_target" } as const;
  }
  return { status: "parsed", plan: parsed.data } as const;
}
