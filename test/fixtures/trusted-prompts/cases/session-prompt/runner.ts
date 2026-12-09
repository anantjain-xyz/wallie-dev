import { trustedPromptValue } from "@fixtures/prompt-safety";

export function render(session: { prompt: string }) {
  return trustedPromptValue("x", session.prompt);
}

export function laundered(session: { prompt: string }) {
  const text = session.prompt;
  return trustedPromptValue("x", `## Task\n\n${text}`);
}
