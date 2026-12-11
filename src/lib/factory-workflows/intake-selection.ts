import { z } from "zod/v4";

export const workflowIntakeSelectionSchema = z
  .object({
    workflowId: z.uuid().toLowerCase(),
    activationId: z.uuid().toLowerCase(),
  })
  .strict();

export type WorkflowIntakeSelection = z.output<typeof workflowIntakeSelectionSchema>;
