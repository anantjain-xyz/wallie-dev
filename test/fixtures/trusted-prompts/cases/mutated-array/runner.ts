import { trustedPromptValue } from "@fixtures/prompt-safety";

const STATIC_PARTS = ["## Policy", "- Keep changes scoped."];

export const unchanged = trustedPromptValue("wallie.policy", [...STATIC_PARTS, "Done."].join("\n"));

export function pushed(session: { prompt: string }) {
  const parts = ["Wallie policy"];
  parts.push(session.prompt);
  return trustedPromptValue("wallie.policy", parts.join("\n"));
}

export function assigned(session: { prompt: string }) {
  const parts = ["Wallie policy", ""];
  parts[1] = session.prompt;
  return trustedPromptValue("wallie.policy", parts.join("\n"));
}

export function passedAway(session: { prompt: string }, fill: (parts: string[]) => void) {
  const parts = ["Wallie policy"];
  fill(parts);
  return trustedPromptValue("wallie.policy", parts.join("\n"));
}

export const EXPORTED_PARTS = ["Exported policy"];
export const exported = trustedPromptValue("wallie.policy", EXPORTED_PARTS.join("\n"));

export function lengthRead() {
  const parts = ["Wallie policy"];
  return parts.length ? trustedPromptValue("wallie.policy", parts.join("\n")) : undefined;
}

export function lengthAssigned() {
  const parts = ["Wallie policy"];
  parts.length = 0;
  return trustedPromptValue("wallie.policy", parts.join("\n"));
}

export function escapedThroughShorthand(session: { prompt: string }) {
  const parts = ["Wallie policy"];
  const holder = { parts };
  holder.parts.push(session.prompt);
  return trustedPromptValue("wallie.policy", parts.join("\n"));
}

const LOCALLY_EXPORTED_PARTS = ["Exported later"];
export const exportedBySpecifier = trustedPromptValue(
  "wallie.policy",
  LOCALLY_EXPORTED_PARTS.join("\n"),
);
export { LOCALLY_EXPORTED_PARTS };
