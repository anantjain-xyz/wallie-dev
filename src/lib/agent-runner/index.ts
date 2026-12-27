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
      if (!opts.claudeCode) {
        throw new Error(
          "claude-code provider requires an Anthropic API key (pass opts.claudeCode to createAgentRunner).",
        );
      }
      return new ClaudeCodeRunner(opts.claudeCode);
    case "codex":
      if (!opts.codex) {
        throw new Error(
          "codex provider requires codex credentials (pass opts.codex to createAgentRunner).",
        );
      }
      return new CodexRunner(opts.codex);
    case "cursor":
      if (!opts.cursor) {
        throw new Error(
          "cursor provider requires Cursor credentials (pass opts.cursor to createAgentRunner).",
        );
      }
      return new CursorRunner(opts.cursor);
    case "opencode":
      if (!opts.openCode) {
        throw new Error(
          "opencode provider requires OpenCode credentials (pass opts.openCode to createAgentRunner).",
        );
      }
      return new OpenCodeRunner(opts.openCode);
    case "pi":
      if (!opts.pi) {
        throw new Error("pi provider requires Pi credentials (pass opts.pi to createAgentRunner).");
      }
      return new PiRunner(opts.pi);
    default:
      throw new Error(
        `Unknown agent provider: "${provider}". Supported: ${AGENT_PROVIDERS.join(", ")}`,
      );
  }
}
