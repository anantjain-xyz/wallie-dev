import { trustedPromptValue } from "@fixtures/prompt-safety";

export const testOnly = (text: string) => trustedPromptValue("agent.prompt", text);
