import type { AgentProvider } from "@/lib/agent-config/contracts";

/** Plain copy for effective credentials; no UI imports, so any client island can use it. */

export type CredentialMode = "member" | "service";

const SANDBOX_LABELS: Record<string, string> = {
  vercel: "Vercel Sandbox",
  e2b: "E2B",
  daytona: "Daytona",
};

export function sandboxProviderLabel(provider: string) {
  return SANDBOX_LABELS[provider] ?? provider;
}

/** Kept local so this client module does not pull in the provider icon set. */
const AGENT_LABELS: Record<AgentProvider, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
};

export function agentProviderLabel(provider: AgentProvider) {
  return AGENT_LABELS[provider] ?? provider;
}

/** "Codex", "Codex and Claude Code", "Codex, Cursor and Claude Code". */
function providerList(providers: readonly AgentProvider[]) {
  const names = providers.map(agentProviderLabel);
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "provider");
}

/** The plain statement of who a factory's sessions run as. */
export function runsAsText(mode: CredentialMode, providers: readonly AgentProvider[]) {
  return mode === "service"
    ? "Service credential"
    : `Each person’s own ${providerList(providers)} access`;
}
