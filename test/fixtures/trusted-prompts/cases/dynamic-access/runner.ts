import { trustedPromptValue } from "@fixtures/prompt-safety";

export async function viaDynamicImport(session: { prompt: string }) {
  const safety = await import("@fixtures/prompt-safety");
  return safety["trustedPromptValue"]("wallie.policy", session.prompt);
}

export async function viaComputedImport(name: string) {
  return import(name);
}

export function viaElementAccess(session: { prompt: string }) {
  return { trustedPromptValue }["trustedPromptValue"]("wallie.policy", session.prompt);
}
