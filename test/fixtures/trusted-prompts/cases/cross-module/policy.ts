import { trustedPromptValue } from "@fixtures/prompt-safety";

import { copied, STATIC_HEADING } from "./source";

export const borrowed = trustedPromptValue("wallie.policy", copied);
export const heading = trustedPromptValue("wallie.policy", STATIC_HEADING);

export function own(input: { sha: string }) {
  return trustedPromptValue("wallie.policy", `${STATIC_HEADING} ${input.sha}`);
}
