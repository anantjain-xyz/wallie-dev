import { z } from "zod/v4";

import { isFactoryDefinitionText } from "@/lib/factory-definitions/text";

export const MAX_DELEGATION_TITLE_LENGTH = 200;
export const MAX_DELEGATION_PROMPT_LENGTH = 20_000;

function boundedWorkflowDelegationText(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .refine((text) => text.length <= maxLength * 2 && [...text].length <= maxLength)
    .refine(isFactoryDefinitionText);
}

export const workflowDelegationRequestSchema = z
  .object({
    title: boundedWorkflowDelegationText(MAX_DELEGATION_TITLE_LENGTH),
    promptMd: boundedWorkflowDelegationText(MAX_DELEGATION_PROMPT_LENGTH),
  })
  .strict();
