export type { AgentRunner } from "./types";

export { DEFAULT_OPENCODE_MODEL, DEFAULT_PI_MODEL } from "./types";
export { loadWorkspaceAgentConfig } from "./workspace-config";

import type { AgentRunner } from "./types";
import { AGENT_PROVIDERS, type AgentProvider } from "@/lib/agent-config/contracts";
import { ClaudeCodeRunner, type ClaudeCodeRunnerOptions } from "./claude-code";
import { CodexRunner, type CodexRunnerOptions } from "./codex";
import { CursorRunner, type CursorRunnerOptions } from "./cursor";
import { OpenCodeRunner, type OpenCodeRunnerOptions } from "./opencode";
import { PiRunner, type PiRunnerOptions } from "./pi";

export interface CreateAgentRunnerOptions {
  /** Required when provider resolves to "claude-code". */
  claudeCode?: ClaudeCodeRunnerOptions;
  /** Required when provider resolves to "codex". */
  codex?: CodexRunnerOptions;
  /** Required when provider resolves to "cursor". */
  cursor?: CursorRunnerOptions;
  /** Required when provider resolves to "opencode". */
  openCode?: OpenCodeRunnerOptions;
  /** Required when provider resolves to "pi". */
  pi?: PiRunnerOptions;
}

/**
 * Factory: create an AgentRunner for the given provider name.
 *
 * CLI providers require credentials or a loader. Session runs pass loaders
 * so each runner authorizes credential delivery after its remote setup.
 */
export function createAgentRunner(
  provider: AgentProvider,
  opts: CreateAgentRunnerOptions = {},
): AgentRunner {
  switch (provider) {
    case "claude-code":
      return new ClaudeCodeRunner(requireOptions(provider, opts.claudeCode));
    case "codex":
      return new CodexRunner(requireOptions(provider, opts.codex));
    case "cursor":
      return new CursorRunner(requireOptions(provider, opts.cursor));
    case "opencode":
      return new OpenCodeRunner(requireOptions(provider, opts.openCode));
    case "pi":
      return new PiRunner(requireOptions(provider, opts.pi));
    default:
      throw new Error(
        `Unknown agent provider: "${provider}". Supported: ${AGENT_PROVIDERS.join(", ")}`,
      );
  }
}

function requireOptions<T>(provider: AgentProvider, options: T | undefined): T {
  if (!options) {
    throw new Error(`${provider} provider requires credentials (pass its options).`);
  }
  return options;
}
