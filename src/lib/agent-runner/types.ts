/**
 * Agent Runner abstraction — defines the contract for launching coding agents
 * inside a per-session sandbox. Implementations stream structured events back
 * to the caller for persistence and real-time UI.
 */

import {
  RECOMMENDED_AGENT_EFFORT,
  UNSET_AGENT_PROVIDER_FALLBACK,
  getRecommendedAgentModel,
} from "@/lib/agent-config/contracts";
import type { AgentEffort } from "@/lib/agent-config/contracts";
import type { FactoryMcpManifest } from "@/lib/factory-mcp/manifest";
import type { AgentProvider, SandboxHandle } from "@/lib/sandbox/types";

// ---------------------------------------------------------------------------
// Agent Events
// ---------------------------------------------------------------------------

export interface AgentEventText {
  type: "text";
  /** Streamed activity retained in Run history; never used as an artifact fallback. */
  text: string;
}

export interface AgentEventToolUse {
  type: "tool_use";
  tool: string;
  input: string;
  /** In-memory correlation only. Persist the resulting causal sequence. */
  callId?: string;
  captureTruncated?: true;
}

export interface AgentEventToolResult {
  type: "tool_result";
  tool: string;
  output: string;
  status: "success" | "error";
  outcome?: "rejected";
  exitCode?: number;
  callId?: string;
  captureTruncated?: true;
}

export interface AgentRunUsage {
  inputTokens: number;
  outputTokens: number;
  /** Defaults to measured. */
  provenance?: "measured" | "estimated";
  costUsd?: number;
  costProvenance?: "measured" | "estimated";
  estimationRevision?: string;
}

export interface AgentEventCompletion {
  type: "completion";
  /** Whether the agent signalled it finished its task (vs. hitting turn limit). */
  taskComplete: boolean;
  summary: string;
  /**
   * Complete final deliverable from the provider's authoritative output boundary.
   * Only this field is eligible for artifact publication. Missing or blank output
   * fails the stage with activity preserved; summary/text/progress are not fallbacks.
   */
  finalOutput?: string;
  /** Token usage and provider-reported cost, if available. */
  usage?: AgentRunUsage;
}

export interface AgentEventError {
  type: "error";
  message: string;
  captureTruncated?: true;
}

export type AgentCaptureGap = "unsupported_event" | "missing_tool_call" | "missing_tool_result";

export type AgentEvent =
  | AgentEventText
  | { type: "progress"; text: string }
  | AgentEventToolUse
  | AgentEventToolResult
  | { type: "usage"; usage: AgentRunUsage; sourceRecoveryRequired?: true }
  | AgentEventCompletion
  | AgentEventError
  | {
      type: "mcp_receipt";
      servers: readonly { slug: string; revision: number; operations: readonly string[] }[];
    }
  | { type: "capture_gap"; reason: AgentCaptureGap; callId?: string };

// ---------------------------------------------------------------------------
// Agent Runner Interface
// ---------------------------------------------------------------------------

export interface AgentRunnerStartInput {
  sessionId: string;
  /**
   * Sandbox the agent CLI runs inside. Owned by the phase; reused across turns.
   * Optional at the interface boundary; current CLI runners (codex,
   * claude-code, cursor, opencode, pi) require it and assert at start.
   */
  sandbox?: SandboxHandle;
  prompt: string;
  /** Optional session ID from a previous turn for continuation. */
  continueSessionId?: string;
  /** Agent run row id, when the provider needs to associate work with a persisted run. */
  runId?: string;
  /** Delivers a factory API key via private files with bounded cleanup. */
  scopedCredential?: true;
  /** Exact admitted scopes and a late, attempt-scoped credential reader. */
  mcp?: {
    manifest: FactoryMcpManifest;
    loadCredentials: () => Promise<ReadonlyMap<string, string>>;
    onCleanup?: (status: "removed" | "failed") => Promise<void>;
  };
  /**
   * Extra secret values to strip from streamed events before persistence.
   * The sandbox GitHub installation token (`GH_TOKEN`) belongs here so tool
   * stdout cannot leak a repository-capable credential into run history.
   */
  secrets?: Array<string | undefined>;
  /** In-memory sink for the exact credentials authorized by this invocation, including refreshed token fields. Never persist or log these values. */
  onSensitiveValue?: (value: string) => void;
  /** Register a reader for credentials the active CLI may refresh before it exits. */
  onCheckpointSensitiveValues?: (read: (signal: AbortSignal) => Promise<readonly string[]>) => void;
  /** Max output tokens for the agent (optional, provider-specific). */
  maxTokens?: number;
  /** Optional deadline signal used by bounded route handlers. */
  signal?: AbortSignal;
}

export interface AgentRunner {
  readonly provider: AgentProvider;

  /**
   * Whether this runner needs a per-session sandbox. CLI runners do; runners
   * that hit a hosted API directly do not. All providers currently supported
   * by the pipeline require sandbox/GitHub provisioning.
   */
  readonly requiresSandbox: boolean;

  /**
   * Launch the agent with the provided prompt.
   * Returns an async iterable of structured events.
   */
  start(input: AgentRunnerStartInput): AsyncIterable<AgentEvent>;
}

// ---------------------------------------------------------------------------
// Agent Runner Configuration
// ---------------------------------------------------------------------------

export interface AgentRunnerConfig {
  /** Which provider to use. */
  provider: AgentProvider;
  /** Model to use (provider-specific, e.g. "gpt-6.3-astra" or "claude-opus-5-5"). */
  model?: string;
  /** Reasoning effort passed to the selected agent CLI. */
  effort?: AgentEffort;
}

export const DEFAULT_CODEX_MODEL = getRecommendedAgentModel("codex");
export const DEFAULT_CLAUDE_CODE_MODEL = getRecommendedAgentModel("claude-code");
export const DEFAULT_CURSOR_MODEL = getRecommendedAgentModel("cursor");
export const DEFAULT_OPENCODE_MODEL = getRecommendedAgentModel("opencode");
export const DEFAULT_PI_MODEL = getRecommendedAgentModel("pi");
export const DEFAULT_AGENT_EFFORT = RECOMMENDED_AGENT_EFFORT;
export const DEFAULT_CODEX_REASONING_EFFORT = DEFAULT_AGENT_EFFORT;
export const DEFAULT_CLAUDE_CODE_EFFORT = DEFAULT_AGENT_EFFORT;

export const DEFAULT_AGENT_RUNNER_CONFIG: AgentRunnerConfig = {
  provider: UNSET_AGENT_PROVIDER_FALLBACK,
  model: getRecommendedAgentModel(UNSET_AGENT_PROVIDER_FALLBACK),
  effort: DEFAULT_AGENT_EFFORT,
};
