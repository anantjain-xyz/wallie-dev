import { trustedPromptValue as mint } from "@fixtures/prompt-safety";
import * as promptSafety from "@fixtures/prompt-safety";

const launder = mint;

export const policy = launder("wallie.policy", "Fixed instructions.");
export const viaNamespace = promptSafety.trustedPromptValue("wallie.policy", "Fixed.");
export { trustedPromptValue } from "@fixtures/prompt-safety";
