import { parseOpenCodeModelId, type AgentEffort } from "@/lib/agent-config/contracts";
import { unavailableMcpAdapterReason } from "@/lib/factory-mcp/adapter-readiness";
import { WALLIE_GIT_IDENTITY_ENV } from "@/lib/sandbox/commit-author";
import { redactSecrets, shellQuote } from "@/lib/sandbox/command";

import { McpAdapterError } from "./mcp-runtime";
import { serializeToolInput } from "./opencode";
import { redactRunSensitiveText, redactRunToolText } from "./redact-sensitive-text";
import { type AgentOutputSafety, prepareRunnerDirectory } from "./safety";
import { withRunnerCredentials, type ScopedRunnerMaterial } from "./scoped-credentials";
import { ToolEventTracker } from "./tool-event-tracker";
import { DEFAULT_AGENT_EFFORT, DEFAULT_PI_MODEL, type AgentEvent, type AgentRunner } from "./types";
import type { AgentRunnerStartInput } from "./types";
import { isCostUsd, isTokenCount, normalizeMeasuredUsage } from "./usage";

export interface PiCredential {
  secret: string;
}

export interface PiRunnerOptions {
  /** Pre-resolved key for the model's provider; session callers use loadCredential. */
  credential?: PiCredential;
  /** Loads the key for the model's provider immediately before launch. */
  loadCredential?: () => Promise<PiCredential>;
  /** Pi model reference in `<provider-id>/<model-id>` form. */
  model?: string;
  /** Pi thinking level. */
  effort?: AgentEffort;
}

/** One completed assistant message from `message_end`, Pi's authoritative message boundary. */
export type PiAssistantMessage = {
  text: string;
  stopReason: string;
  errorMessage?: string;
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number } | "invalid";
};

export type ParsedPiLine = {
  events: AgentEvent[];
  sessionId?: string;
  assistant?: PiAssistantMessage;
  settled?: { aborted: boolean };
};

/**
 * Pi coding agent runner (`pi --mode json`).
 *
 * The provider key is written to `auth.json` in a private agent directory
 * passed with `--agent-dir`, keyed by the Pi provider id (the segment before
 * the first slash of the model). That directory replaces `~/.pi/agent`, so no
 * user settings, extensions, MCP servers, or saved trust decisions load.
 * Project-local `.pi` resources stay untrusted; repository skills under
 * `.agents/skills` are loaded explicitly.
 */
export class PiRunner implements AgentRunner {
  readonly provider = "pi";
  readonly requiresSandbox = true;

  private readonly model: string;
  private readonly modelProviderId: string;

  constructor(private readonly options: PiRunnerOptions) {
    this.model = options.model ?? DEFAULT_PI_MODEL;
    const parsed = parseOpenCodeModelId(this.model);
    if (!parsed) {
      throw new Error(`PiRunner requires a "<provider-id>/<model-id>" model, got "${this.model}".`);
    }
    this.modelProviderId = parsed.providerId;
    if (!options.loadCredential && !options.credential?.secret) {
      throw missingCredentialError(this.modelProviderId);
    }
  }

  start(input: AgentRunnerStartInput): AsyncIterable<AgentEvent> {
    return withRunnerCredentials(input, (safety, material) =>
      this.startUnsafe(input, safety, material),
    );
  }

  private async *startUnsafe(
    input: AgentRunnerStartInput,
    safety: AgentOutputSafety,
    material?: ScopedRunnerMaterial,
  ): AsyncIterable<AgentEvent> {
    const unavailable = input.mcp && unavailableMcpAdapterReason(this.provider);
    if (unavailable) throw new McpAdapterError(unavailable);
    if (!input.sandbox) throw new Error("PiRunner requires a sandbox.");
    // Each invocation owns a fresh agent directory, so there is no session to resume.
    if (input.continueSessionId) throw new Error("Pi cannot resume a previous session.");
    const sandbox = input.sandbox;

    const directory = await prepareRunnerDirectory(this.provider, sandbox, input.signal);
    const agentDir = `${directory}/agent`;
    const authFile = `${agentDir}/auth.json`;
    const promptFile = `${directory}/prompt.txt`;
    await sandbox.writeFile(promptFile, input.prompt, { mode: 0o600 });

    const args = [
      "--mode",
      "json",
      "--no-session",
      "--agent-dir",
      agentDir,
      "--no-approve",
      "--no-mcp",
      "--model",
      this.model,
      "--thinking",
      this.options.effort ?? DEFAULT_AGENT_EFFORT,
    ];
    const command = [
      "set -e",
      "skills=",
      // Project trust stays off; repository skills are the one resource Wallie loads.
      'if [ -d .agents/skills ] && [ ! -L .agents/skills ]; then skills="--skill .agents/skills"; fi',
      `exec pi ${args.map(shellQuote).join(" ")} $skills < ${shellQuote(promptFile)}`,
    ].join("\n");

    input.signal?.throwIfAborted();
    const credential = this.options.loadCredential
      ? await this.options.loadCredential()
      : this.options.credential;
    if (!credential?.secret) throw missingCredentialError(this.modelProviderId);
    safety.addSecret(credential.secret);
    input.signal?.throwIfAborted();
    const authJson = `${JSON.stringify({
      [this.modelProviderId]: { type: "api_key", key: piLiteralConfigValue(credential.secret) },
    })}\n`;
    if (material) await material.writeFile(authFile, authJson);
    else await sandbox.writeFile(authFile, authJson, { mode: 0o600 });
    input.signal?.throwIfAborted();

    const options = {
      cwd: sandbox.repoPath,
      env: { CI: "1", PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1", ...WALLIE_GIT_IDENTITY_ENV },
      signal: input.signal,
    };
    const proc = material
      ? await material.exec("bash", ["-lc", command], options)
      : await sandbox.exec("bash", ["-lc", command], options);

    const secrets = [credential.secret, ...(input.secrets ?? [])];
    let stdout = "";
    let stderr = "";
    let sessionId: string | undefined;
    let lastAssistant: PiAssistantMessage | undefined;
    let aborted = false;
    const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    let hasUsage = false;
    let usageInvalid = false;
    let hasCompleteCost = true;
    const tools = new ToolEventTracker();

    function* eventsForLine(line: string): Iterable<AgentEvent> {
      const parsed = parsePiJsonLine(line, secrets);
      if (!parsed) return;
      if (parsed.sessionId) sessionId = parsed.sessionId;
      if (parsed.settled?.aborted) aborted = true;
      if (parsed.assistant) {
        lastAssistant = parsed.assistant;
        const messageUsage = parsed.assistant.usage;
        if (messageUsage === "invalid") usageInvalid = true;
        else if (messageUsage) {
          hasUsage = true;
          usage.inputTokens += messageUsage.inputTokens;
          usage.outputTokens += messageUsage.outputTokens;
          if (messageUsage.costUsd === undefined) hasCompleteCost = false;
          else usage.costUsd += messageUsage.costUsd;
        }
      }
      const tracked = parsed.events.flatMap((event): AgentEvent[] => {
        if (event.type === "tool_use") return tools.start(event);
        if (event.type === "tool_result") return tools.finish(event);
        return [event];
      });
      yield* tracked;
    }

    for await (const log of proc.logs()) {
      if (log.stream === "stderr") {
        stderr += log.data;
        continue;
      }
      stdout += log.data;
      const lines = stdout.split("\n");
      stdout = lines.pop() ?? "";
      for (const line of lines) yield* eventsForLine(line);
    }
    if (stdout.trim()) yield* eventsForLine(stdout);

    const code = await proc.exitCode;
    yield* tools.gaps();

    const finalUsage =
      hasUsage && !usageInvalid
        ? normalizeMeasuredUsage(
            usage.inputTokens,
            usage.outputTokens,
            hasCompleteCost ? usage.costUsd : undefined,
          )
        : undefined;
    const fail = function* (message: string, captureTruncated?: true): Iterable<AgentEvent> {
      if (finalUsage) {
        yield {
          type: "completion",
          taskComplete: false,
          summary: "Pi session ended unsuccessfully",
          usage: finalUsage,
        };
      }
      yield {
        type: "error",
        message: redactSecrets(message, secrets),
        ...(captureTruncated ? { captureTruncated } : {}),
      };
    };

    if (code !== 0) {
      const redactedStderr = redactRunSensitiveText(safety.redact(stderr).trim());
      yield* fail(
        `pi CLI exited with code ${code}: ${redactedStderr.slice(0, 500) || "(no stderr)"}`,
        redactedStderr.length > 500 ? true : undefined,
      );
      return;
    }
    // JSON mode exits 0 after a failed or aborted response; the last assistant
    // message is the only authoritative outcome of the run.
    if (aborted) {
      yield* fail("Pi aborted the run.");
      return;
    }
    if (!lastAssistant) {
      yield* fail("Pi ended without a response.");
      return;
    }
    if (lastAssistant.stopReason !== "stop") {
      yield* fail(
        lastAssistant.errorMessage ??
          (lastAssistant.stopReason === "length"
            ? "Pi stopped at the model's output token limit."
            : `Pi response ended with stop reason "${lastAssistant.stopReason}".`),
      );
      return;
    }
    yield {
      type: "completion",
      taskComplete: true,
      summary: sessionId ? `Pi session: ${sessionId}` : "Pi session completed",
      ...(lastAssistant.text.trim() ? { finalOutput: lastAssistant.text } : {}),
      ...(finalUsage ? { usage: finalUsage } : {}),
    };
  }
}

/**
 * Pi resolves `auth.json` keys as templates: a leading `!` runs a command and
 * `$NAME` reads the environment. `$!` and `$$` are its literal escapes.
 */
export function piLiteralConfigValue(value: string): string {
  return value.replaceAll("$", () => "$$").replace(/^!/, () => "$!");
}

/** Events that carry nothing Wallie records; message content arrives at `message_end`. */
const SILENT_EVENT_TYPES = new Set([
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "tool_execution_update",
  "queue_update",
  "compaction_start",
  "compaction_end",
  "auto_retry_start",
  "auto_retry_end",
  "session_info_changed",
  "thinking_level_changed",
]);

// Event reference: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md
export function parsePiJsonLine(
  line: string,
  secrets: Array<string | undefined> = [],
): ParsedPiLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { events: [{ type: "capture_gap", reason: "unsupported_event" }] };
  }
  if (!isRecord(value)) return { events: [{ type: "capture_gap", reason: "unsupported_event" }] };

  switch (value.type) {
    case "session":
      return { events: [], ...(typeof value.id === "string" ? { sessionId: value.id } : {}) };
    case "agent_settled":
      return { events: [], settled: { aborted: value.aborted === true } };
    case "message_end":
      return parseMessageEnd(value.message, secrets);
    case "tool_execution_start": {
      const tool = toolName(value.toolName);
      if (!tool || !isRecord(value.args)) {
        return { events: [{ type: "capture_gap", reason: "unsupported_event", ...callId(value) }] };
      }
      return {
        events: [
          { type: "tool_use", tool, ...callId(value), ...serializeToolInput(value.args, secrets) },
        ],
      };
    }
    case "tool_execution_end": {
      const tool = toolName(value.toolName);
      const output = isRecord(value.result) ? contentText(value.result.content) : null;
      if (!tool || output === null) {
        return { events: [{ type: "capture_gap", reason: "unsupported_event", ...callId(value) }] };
      }
      return {
        events: [
          {
            type: "tool_result",
            tool,
            ...callId(value),
            output: redactRunToolText(redactSecrets(output, secrets)),
            status: value.isError === true ? "error" : "success",
          },
        ],
      };
    }
  }
  if (typeof value.type === "string" && SILENT_EVENT_TYPES.has(value.type)) return { events: [] };
  return { events: [{ type: "capture_gap", reason: "unsupported_event" }] };
}

function parseMessageEnd(message: unknown, secrets: Array<string | undefined>): ParsedPiLine {
  if (!isRecord(message)) return { events: [{ type: "capture_gap", reason: "unsupported_event" }] };
  // User, system, and tool-result messages repeat input or tool output already captured.
  if (message.role !== "assistant") return { events: [] };
  const text = redactSecrets(contentText(message.content) ?? "", secrets);
  const errorMessage =
    typeof message.errorMessage === "string" && message.errorMessage.trim()
      ? redactSecrets(message.errorMessage, secrets)
      : undefined;
  const stopReason = typeof message.stopReason === "string" ? message.stopReason : "";
  const usage = message.usage === undefined ? undefined : parseUsage(message.usage);
  // A failed request reports zero placeholders, which say nothing about what it consumed.
  const placeholderUsage =
    (stopReason === "error" || stopReason === "aborted") &&
    usage !== "invalid" &&
    usage?.inputTokens === 0 &&
    usage.outputTokens === 0;
  return {
    events: text.trim() ? [{ type: "progress", text }] : [],
    assistant: {
      text,
      stopReason,
      ...(errorMessage ? { errorMessage } : {}),
      ...(usage && !placeholderUsage ? { usage } : {}),
    },
  };
}

function parseUsage(usage: unknown): PiAssistantMessage["usage"] {
  if (!isRecord(usage)) return "invalid";
  const { input, output, cacheRead = 0, cacheWrite = 0 } = usage;
  if (
    !isTokenCount(input) ||
    !isTokenCount(output) ||
    !isTokenCount(cacheRead) ||
    !isTokenCount(cacheWrite)
  ) {
    return "invalid";
  }
  const inputTokens = input + cacheRead + cacheWrite;
  if (!isTokenCount(inputTokens)) return "invalid";
  // Pi prices from its model catalog and reports zero for unpriced models, so
  // a zero total is unknown rather than free unless the provider reported it.
  const cost = isRecord(usage.cost) ? usage.cost : null;
  const total = cost?.total;
  const known = isCostUsd(total) && (total > 0 || cost?.totalFromProvider === true);
  return { inputTokens, outputTokens: output, ...(known ? { costUsd: total } : {}) };
}

/** Joins the text blocks of a message or tool result; thinking and tool calls are excluded. */
function contentText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        isRecord(block) && block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function toolName(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function callId(value: Record<string, unknown>): { callId?: string } {
  return typeof value.toolCallId === "string" && value.toolCallId
    ? { callId: value.toolCallId }
    : {};
}

function missingCredentialError(providerId: string): Error {
  return new Error(
    `PiRunner requires an API key for provider "${providerId}". Add it in Settings before running this model.`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
