import { trustedPromptValue } from "@fixtures/prompt-safety";

export function render(source: string) {
  return trustedPromptValue(source, "Fixed instructions.");
}
