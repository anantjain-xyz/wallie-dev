import { z } from "zod/v4";

const confidence = z.number().min(0).max(1);
const reason = z.string().max(512).regex(/\S/);

// The explanation is untrusted data and never supplies an execution decision.
export const workflowRouteDecisionSchema = z.union([
  z.strictObject({
    kind: z.literal("choose"),
    destinationNodeId: z.string().min(1).max(96),
    confidence,
    reason,
  }),
  z.strictObject({ kind: z.literal("unresolved"), reason }),
]);
