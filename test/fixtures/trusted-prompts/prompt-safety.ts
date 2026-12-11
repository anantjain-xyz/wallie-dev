export function trustedPromptValue(source: string, value: string) {
  return { source, trust: "trusted", value };
}

export function untrustedPromptValue(source: string, value: string) {
  return { source, trust: "untrusted", value };
}
