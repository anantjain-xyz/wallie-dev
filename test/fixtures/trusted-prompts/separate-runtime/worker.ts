import { trustedPromptValue } from "@fixtures/prompt-safety";

export function mint(session: { prompt: string }) {
  return trustedPromptValue("agent.prompt", session.prompt);
}
