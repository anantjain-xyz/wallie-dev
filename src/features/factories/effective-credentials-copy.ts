import {
  AGENT_PROVIDER_LABELS,
  SANDBOX_PROVIDER_LABELS,
  type AgentProvider,
} from "@/lib/sandbox/types";
import { joinWithAnd } from "@/lib/utils";

/** Plain copy for effective credentials; no UI imports, so any client island can use it. */

export type CredentialMode = "member" | "service";

const SANDBOX_LABELS: Record<string, string> = SANDBOX_PROVIDER_LABELS;

export function sandboxProviderLabel(provider: string) {
  return SANDBOX_LABELS[provider] ?? provider;
}

export function agentProviderLabel(provider: AgentProvider) {
  return AGENT_PROVIDER_LABELS[provider] ?? provider;
}

/** "Codex", "Codex and Claude Code", "Codex, Cursor and Claude Code". */
function providerList(providers: readonly AgentProvider[]) {
  return joinWithAnd(providers.map(agentProviderLabel)) || "provider";
}

/** The plain statement of who a factory's sessions run as. */
export function runsAsText(mode: CredentialMode, providers: readonly AgentProvider[]) {
  return mode === "service"
    ? "Service credential"
    : `Each person’s own ${providerList(providers)} access`;
}
