import { trustedPromptValue } from "@fixtures/prompt-safety";

const RULES = `- Keep changes scoped.`;
const HEADING = "## Policy";

export const literal = trustedPromptValue("wallie.policy", "Fixed instructions.");
export const composed = trustedPromptValue(
  "wallie.policy",
  [HEADING, RULES, `${RULES}\n`].join("\n"),
);

export function repair(input: { sha: string; retried: boolean }) {
  const opening = input.retried ? "A person retried this run." : "Wallie started this run.";
  return trustedPromptValue("wallie.policy", `${opening} CI failed on ${input.sha}.`);
}
