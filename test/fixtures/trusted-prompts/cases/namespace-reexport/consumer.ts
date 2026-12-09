import { safety } from "./barrel";

export const mint = (prompt: string) => safety["trustedPromptValue"]("agent.prompt", prompt);
