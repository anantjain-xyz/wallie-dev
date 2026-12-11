import {
  OPENCODE_MODEL_ALIAS_MARKER,
  OPENCODE_ZEN_PROVIDER_ID,
  parseOpenCodeModelId,
} from "@/lib/agent-config/contracts";
import {
  getBenchmarkInferenceProvider,
  type BenchmarkInferenceProvider,
} from "@/lib/factory-benchmarks/inference-providers";
import type { OpenCodeCredential } from "@/lib/opencode/contracts";
import { WALLIE_GIT_IDENTITY_ENV } from "@/lib/sandbox/commit-author";
import { redactSecrets, shellQuote } from "@/lib/sandbox/command";
import type { SandboxExecHandle } from "@/lib/sandbox/types";
import type { AgentEvent, AgentRunUsage, AgentRunner, AgentRunnerStartInput } from "./types";
import { McpAdapterError, prepareMcpAdapter } from "./mcp-runtime";
import { redactRunSensitiveText, redactRunToolText } from "./redact-sensitive-text";
import { type AgentOutputSafety, prepareRunnerDirectory } from "./safety";
import { withRunnerCredentials, type ScopedRunnerMaterial } from "./scoped-credentials";
import { ToolEventTracker } from "./tool-event-tracker";
import { DEFAULT_OPENCODE_MODEL } from "./types";
import { isTokenCount, normalizeMeasuredUsage } from "./usage";
import { BENCHMARK_REPLAY_API_PLACEHOLDER, launchBenchmarkCli } from "./benchmark-replay";

export type OpenCodeRunnerAuth = {
  /** User-supplied OpenCode Zen API key, if connected. */
  credential?: OpenCodeCredential | null;
  /** Custom provider keys keyed by OpenCode provider id. Never includes `opencode`. */
  providerCredentials?: Readonly<Record<string, OpenCodeCredential>>;
};

export type OpenCodeRunnerOptions =
  | (OpenCodeRunnerAuth & {
      isolatedBenchmark?: false;
      /** Load current credentials immediately before writing sandbox authentication. */
      loadAuth?: () => Promise<OpenCodeRunnerAuth>;
      /** OpenCode model identifier in provider/model form. */
      model?: string;
    })
  | {
      isolatedBenchmark: true;
      model: string;
      executablePath: string;
      credential?: never;
      providerCredentials?: never;
      loadAuth?: never;
    };

export type ParsedOpenCodeLine = {
  events: AgentEvent[];
  sessionId?: string;
  messageId?: string;
  textPartId?: string;
  step?: { kind: "start" } | { kind: "finish"; reason: string };
  usage?: AgentRunUsage;
  /** A malformed step invalidates the whole run's usage, rather than a partial total. */
  usageInvalid?: boolean;
};

// Sandbox setup writes the approved checkout token to the original home. Bind
// the GitHub HTTPS helper to that file before OpenCode changes HOME.
/**
 * OpenCode defaults `external_directory` to "ask", and non-interactive
 * `opencode run` auto-rejects every ask, ending the turn with exit code 0.
 * Wallie hands the agent run-scoped files under `/tmp` (validation plans,
 * memory proposals, attachments) and agents routinely inspect toolchain paths
 * outside the checkout. The sandbox, not this rule, is the isolation boundary.
 */
export const OPENCODE_RUN_PERMISSION = { external_directory: "allow" } as const;

export const openCodeGitCredentialConfig = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
  GIT_CONFIG_VALUE_1: '!git credential-store --file "$WALLIE_GIT_CREDENTIAL_FILE"',
};

/**
 * OpenCode CLI runner.
 *
 * Keys are materialized in an isolated XDG data directory rather than passed
 * through the process environment or command line. `auth.json` is keyed by
 * OpenCode provider id (the segment before the first slash of `--model`).
 * OpenCode emits one JSON object per line in `--format json` mode; those
 * objects are translated into Wallie's provider-neutral AgentEvent contract.
 */
export class OpenCodeRunner implements AgentRunner {
  readonly provider = "opencode";
  readonly requiresSandbox = true;

  private readonly model: string;
  private readonly modelId: string;
  private readonly modelProviderId: string;
  private readonly replayProvider?: BenchmarkInferenceProvider;

  constructor(private readonly options: OpenCodeRunnerOptions) {
    this.model = options.model ?? DEFAULT_OPENCODE_MODEL;
    const parsed = parseOpenCodeModelId(this.model);
    if (!parsed) {
      throw new Error(
        `OpenCodeRunner requires a "<provider-id>/<model-id>" model, got "${this.model}".`,
      );
    }
    this.modelId = parsed.modelId;
    this.modelProviderId = parsed.providerId;
    if (options.isolatedBenchmark) {
      // The OpenCode provider id is the benchmark inference provider id.
      const provider = getBenchmarkInferenceProvider(parsed.providerId);
      if (!provider?.harnesses.includes("opencode")) {
        throw new Error(
          "Isolated OpenCode replay requires a registered benchmark inference provider.",
        );
      }
      this.replayProvider = provider;
    }
    if (
      !options.isolatedBenchmark &&
      !options.loadAuth &&
      !secretForProvider(options, parsed.providerId)
    ) {
      throw missingProviderCredentialError(parsed.providerId);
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
    const { sandbox } = input;
    if (!sandbox) {
      throw new Error("OpenCodeRunner requires a sandbox.");
    }
    if (input.mcp && !material) {
      throw new McpAdapterError("OpenCode MCP requires scoped credential delivery.");
    }
    if (input.mcp && input.continueSessionId) {
      throw new McpAdapterError("OpenCode cannot resume a run with pinned MCP operations.");
    }
    const replay = this.options.isolatedBenchmark === true;
    const replayProvider = this.replayProvider;
    // The constructor resolves a provider for every isolated replay.
    if (replay && !replayProvider)
      throw new Error(
        "Isolated OpenCode replay requires a registered benchmark inference provider.",
      );
    if (replay && (input.mcp || input.scopedCredential || input.continueSessionId))
      throw new Error("Isolated OpenCode replay requires a fresh local task.");

    const root = await prepareRunnerDirectory(this.provider, sandbox, input.signal);
    const dataHome = `${root}/data`;
    const configHome = `${root}/config`;
    const configDirectory = `${configHome}/opencode`;
    const configFile = `${configDirectory}/opencode.json`;
    const authFile = `${dataHome}/opencode/auth.json`;
    const promptFile = `${root}/prompt.txt`;

    await sandbox.writeFile(promptFile, input.prompt, { mode: 0o600 });
    const mcp =
      input.mcp && material
        ? await prepareMcpAdapter({
            runtime: input.mcp,
            sandbox,
            directory: root,
            signal: input.signal,
            material,
          })
        : undefined;
    if (mcp && material) {
      material.trackFile(`${configDirectory}/AGENTS.md`);
      const servers = Object.fromEntries(
        mcp.servers.map(({ name, command, args }) => [
          name,
          { type: "local", enabled: true, command: [command, ...args] },
        ]),
      );
      await material.writeFile(
        configFile,
        `${JSON.stringify({
          mcp: servers,
          enabled_providers: [this.modelProviderId],
          share: "disabled",
          permission: OPENCODE_RUN_PERMISSION,
        })}\n`,
      );
    } else if (replay && replayProvider) {
      await sandbox.writeFile(
        configFile,
        JSON.stringify({
          mcp: {},
          enabled_providers: [replayProvider.providerId],
          model: this.model,
          small_model: this.model,
          share: "disabled",
          provider: {
            [replayProvider.providerId]: {
              npm: replayProvider.opencode.npm,
              options: { baseURL: replayProvider.opencode.baseURL },
              whitelist: [this.modelId],
              models: { [this.modelId]: { name: this.modelId } },
            },
          },
          permission: { webfetch: "deny", websearch: "deny", external_directory: "deny" },
        }),
        { mode: 0o600 },
      );
    } else {
      await sandbox.writeFile(
        configFile,
        `${JSON.stringify({ mcp: {}, permission: OPENCODE_RUN_PERMISSION })}\n`,
        { mode: 0o600 },
      );
    }

    input.signal?.throwIfAborted();
    const auth: OpenCodeRunnerAuth =
      replay && replayProvider
        ? {
            providerCredentials: {
              [replayProvider.providerId]: { secret: BENCHMARK_REPLAY_API_PLACEHOLDER },
            },
          }
        : this.options.loadAuth
          ? await this.options.loadAuth()
          : this.options;
    input.signal?.throwIfAborted();
    const modelKey = secretForProvider(auth, this.modelProviderId);
    if (!modelKey) {
      throw missingProviderCredentialError(this.modelProviderId);
    }
    safety.addSecret(auth.credential?.secret);
    for (const credential of Object.values(auth.providerCredentials ?? {})) {
      safety.addSecret(credential.secret);
    }
    const authEntries = mcp
      ? { [this.modelProviderId]: { type: "api", key: modelKey } }
      : buildOpenCodeAuthEntries(auth, this.modelProviderId);
    const authJson = `${JSON.stringify(authEntries)}\n`;
    if (mcp && material) await mcp.stageCredentials(material, safety);
    if (material) await material.writeFile(authFile, authJson);
    else await sandbox.writeFile(authFile, authJson, { mode: 0o600 });
    input.signal?.throwIfAborted();

    const cliArgs = ["run", "--format", "json", "--model", this.model];
    if (input.continueSessionId) {
      cliArgs.push("--session", input.continueSessionId);
    }

    const environment = {
      CI: "1",
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: dataHome,
      XDG_STATE_HOME: `${root}/state`,
      XDG_CACHE_HOME: `${root}/cache`,
      OPENCODE_CONFIG: configFile,
      OPENCODE_CONFIG_DIR: configDirectory,
      OPENCODE_CONFIG_CONTENT: "{}",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      ...WALLIE_GIT_IDENTITY_ENV,
    };
    const isolatedEnvironment = {
      ...environment,
      HOME: root,
      TMPDIR: root,
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_PURE: "1",
    };
    const cli = `opencode ${cliArgs.map(shellQuote).join(" ")} < ${shellQuote(promptFile)}`;
    const gitAuth = [
      'WALLIE_GIT_CREDENTIAL_FILE="$HOME/.git-credentials"',
      ...Object.entries(openCodeGitCredentialConfig).map(([key, value]) =>
        shellQuote(`${key}=${value}`),
      ),
    ].join(" ");
    const launchCli = (command: string) =>
      mcp
        ? `exec env -i PATH="$PATH" ${gitAuth} ${Object.entries(isolatedEnvironment)
            .map(([key, value]) => shellQuote(`${key}=${value}`))
            .join(" ")} ${command}`
        : `export ${gitAuth}\nexport HOME=${shellQuote(root)} TMPDIR=${shellQuote(root)}\n${command}`;
    const launch = launchCli(cli);
    // Every OpenCode process that can read the staged credential passes this
    // check first, including the model catalog lookup after a failed run.
    const isolation = [
      "set -e",
      "unset OPENCODE_TEST_HOME OPENCODE_TEST_MANAGED_CONFIG_DIR",
      'managed_user="$(id -un 2>/dev/null || printf user)"',
      `for managed_dir in /etc/opencode '/Library/Application Support/opencode' '/Library/Managed Preferences/ai.opencode.managed.plist' "/Library/Managed Preferences/$managed_user/ai.opencode.managed.plist"; do`,
      '  if [ -e "$managed_dir" ] || [ -L "$managed_dir" ]; then',
      "    printf '%s\\n' 'Wallie requires an isolated OpenCode MCP configuration.' >&2",
      "    exit 1",
      "  fi",
      "done",
    ];
    const shellCmd = [
      ...isolation,
      "for instructions in AGENTS.md CLAUDE.md; do",
      '  if [ -f "$instructions" ] && [ ! -L "$instructions" ]; then',
      `    cp -- "$instructions" ${shellQuote(`${configDirectory}/AGENTS.md`)}`,
      "    break",
      "  fi",
      "done",
      launch,
    ].join("\n");
    const options = {
      cwd: sandbox.repoPath,
      ...(mcp || replay ? {} : { env: environment }),
      signal: input.signal,
    };
    const shellFlag = mcp ? "-c" : "-lc";
    const shellArgs = [shellFlag, shellCmd];
    const shell = mcp ? "sh" : "bash";
    /**
     * Run `opencode models <provider>` through the same isolation check, home
     * and credential as the run, and return its listing. The catalog is
     * advisory: a lookup that fails or outlives its deadline returns nothing.
     */
    const listModels = async (refresh: boolean): Promise<string | undefined> => {
      const deadline = AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS);
      const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
      const provider = shellQuote(this.modelProviderId);
      // With its background fetch left on, OpenCode fetches the catalog twice
      // and a slow catalog host holds a refresh for over a minute.
      const command = refresh
        ? `OPENCODE_DISABLE_MODELS_FETCH=1 opencode models ${provider} --refresh`
        : `opencode models ${provider}`;
      const catalogArgs = [shellFlag, [...isolation, launchCli(command)].join("\n")];
      let listing: string | undefined;
      let models: SandboxExecHandle | undefined;
      let settled = false;
      try {
        // Scoped credentials are removed by their owner, which must be able to
        // stop every process that can still read them.
        models = await (material
          ? material.exec(shell, catalogArgs, { ...options, signal })
          : sandbox.exec(shell, catalogArgs, { ...options, signal }));
        const exit = await beforeAbort(models.exitCode, signal);
        settled = true;
        if (exit === 0) listing = (await beforeAbort(models.output(), signal)).stdout;
      } catch {
        // The run, or its original failure, still stands.
      } finally {
        // Not every sandbox stops a command when its signal aborts.
        if (models && !settled) await models.kill("SIGKILL").catch(() => undefined);
      }
      input.signal?.throwIfAborted();
      return listing;
    };
    // Each run has an empty cache, so OpenCode resolves the model against the
    // catalog bundled into its binary while it fetches the current one in the
    // background. A model released after the installed build then fails
    // whenever the run outpaces that fetch, so the cache is filled first.
    // Replay pins its own model and never fetches the catalog.
    if (!replay) await listModels(true);
    const proc = replay
      ? await launchBenchmarkCli({
          sandbox,
          executablePath: this.options.executablePath,
          args: cliArgs,
          promptFile,
          signal: input.signal,
          environment: { ...isolatedEnvironment, OPENCODE_DISABLE_MODELS_FETCH: "1" },
        })
      : material
        ? await material.exec(shell, shellArgs, options)
        : await sandbox.exec(shell, shellArgs, options);

    const secrets = [
      auth.credential?.secret,
      ...Object.values(auth.providerCredentials ?? {}).map((credential) => credential.secret),
      ...(input.secrets ?? []),
    ];
    let stdoutBuf = "";
    let stderrBuf = "";
    let lastSessionId: string | undefined;
    let hadError = false;
    const deferredErrors: Extract<AgentEvent, { type: "error" }>[] = [];
    const usage = { inputTokens: 0, outputTokens: 0 };
    let costUsd = 0;
    let hasUsage = false;
    let usageInvalid = false;
    let hasCompleteCost = true;
    const messageText = new Map<string, Map<string, string>>();
    const tools = new ToolEventTracker();
    let lastStep: { messageId: string | undefined; reason: string | undefined } | undefined;
    let rejectedPermissionTool: string | undefined;

    const handleLine = (line: string): AgentEvent[] => {
      const parsed = parseOpenCodeLine(mcp ? safety.redact(line) : line, secrets);
      if (!parsed) return [];
      if (parsed.sessionId) lastSessionId = parsed.sessionId;
      if (parsed.step) {
        if (parsed.step.kind === "start") rejectedPermissionTool = undefined;
        lastStep = {
          messageId: parsed.messageId,
          reason: parsed.step.kind === "finish" ? parsed.step.reason : undefined,
        };
      }
      if (parsed.messageId && parsed.textPartId) {
        for (const event of parsed.events) {
          if (event.type !== "progress") continue;
          let parts = messageText.get(parsed.messageId);
          if (!parts) {
            parts = new Map();
            messageText.set(parsed.messageId, parts);
          }
          parts.set(parsed.textPartId, event.text);
        }
      }
      if (parsed.usageInvalid) usageInvalid = true;
      if (parsed.usage) {
        usage.inputTokens += parsed.usage.inputTokens;
        usage.outputTokens += parsed.usage.outputTokens;
        if (!isTokenCount(usage.inputTokens) || !isTokenCount(usage.outputTokens)) {
          usageInvalid = true;
        }
        hasUsage = true;
        if (parsed.usage.costUsd === undefined) hasCompleteCost = false;
        else costUsd += parsed.usage.costUsd;
      }
      const events = parsed.events.map((event) => {
        if (event.type === "error") {
          hadError = true;
          return {
            ...event,
            message: redactSecrets(event.message, secrets),
          };
        }
        if (event.type === "text" || event.type === "progress") {
          return {
            ...event,
            text: redactSecrets(event.text, secrets),
          };
        }
        if (event.type === "tool_use") {
          return {
            ...event,
            input: redactSecrets(event.input, secrets),
          };
        }
        if (event.type === "completion") {
          return {
            ...event,
            summary: redactSecrets(event.summary, secrets),
          };
        }
        return event;
      });
      const tracked = events.flatMap((event) => {
        if (event.type === "tool_use") {
          rejectedPermissionTool = undefined;
          return tools.start(event);
        }
        if (event.type === "tool_result") {
          const finished = tools.finish(event);
          if (finished.some((entry) => entry.type === "tool_result")) {
            rejectedPermissionTool =
              event.status === "error" && OPENCODE_PERMISSION_REJECTION_PATTERN.test(event.output)
                ? event.tool
                : undefined;
          }
          return finished;
        }
        if (event.type === "progress" || event.type === "text") {
          rejectedPermissionTool = undefined;
        }
        if (event.type === "error") {
          deferredErrors.push(event);
          return [];
        }
        return [event];
      });
      const repeatedResult =
        events.some((event) => event.type === "tool_result") &&
        !tracked.some((event) => event.type === "tool_result");
      return repeatedResult ? tracked.filter((event) => event.type !== "capture_gap") : tracked;
    };

    for await (const log of proc.logs()) {
      if (log.stream === "stderr") {
        stderrBuf += log.data;
        continue;
      }

      stdoutBuf += log.data;
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        for (const event of handleLine(line)) yield event;
      }
    }

    if (stdoutBuf.trim()) {
      for (const event of handleLine(stdoutBuf)) yield event;
    }

    const code = await proc.exitCode;
    yield* tools.gaps();
    // OpenCode reports an unknown model only as an opaque error event with no
    // stderr. When it reports an error before any model step, the provider
    // catalog this same installation and credential resolve is read, so the
    // cause is stated. A launch that never reached OpenCode, such as the
    // isolation check refusing to start it, reports its own failure instead.
    // No step ran, so there is no usage to report.
    if (hadError && !lastStep && !replay) {
      const listing = await listModels(false);
      const unknownModel = listing && describeUnknownOpenCodeModel(this.model, listing);
      if (unknownModel) {
        yield { type: "error", message: unknownModel };
        return;
      }
    }
    const finalUsage =
      hasUsage && !usageInvalid
        ? normalizeMeasuredUsage(
            usage.inputTokens,
            usage.outputTokens,
            hasCompleteCost ? costUsd : undefined,
          )
        : undefined;
    const failedCompletion = finalUsage
      ? ({
          type: "completion",
          taskComplete: false,
          summary: "OpenCode session ended unsuccessfully",
          usage: finalUsage,
        } satisfies AgentEvent)
      : undefined;
    if (code !== 0) {
      if (failedCompletion) yield failedCompletion;
      yield* deferredErrors;
      const redactedStderr = redactRunSensitiveText(safety.redact(stderrBuf).trim());
      yield {
        type: "error",
        message: redactSecrets(
          `opencode CLI exited with code ${code}: ${redactedStderr.slice(0, 500) || "(no stderr)"}`,
          secrets,
        ),
        ...(redactedStderr.length > 500 ? { captureTruncated: true } : {}),
      };
      return;
    }

    if (hadError) {
      if (failedCompletion) yield failedCompletion;
      yield* deferredErrors;
      return;
    }

    if (mcp) {
      try {
        yield await mcp.verifyReady();
      } catch (error) {
        if (failedCompletion) yield failedCompletion;
        throw error;
      }
    }

    // OpenCode's JSON stream has no run-level result. Only text belonging to
    // the last completed stop step is a final deliverable; tool-step narration
    // and streams missing that boundary remain activity only.
    const finalParts =
      lastStep?.reason === "stop" && lastStep.messageId
        ? messageText.get(lastStep.messageId)
        : undefined;
    const finalOutput = finalParts ? [...finalParts.values()].join("\n") : undefined;
    if (!finalOutput?.trim() && rejectedPermissionTool) {
      if (failedCompletion) yield failedCompletion;
      yield {
        type: "error",
        message: redactSecrets(
          `OpenCode aborted after auto-rejecting a permission request for "${rejectedPermissionTool}" in non-interactive mode.`,
          secrets,
        ),
      };
      return;
    }
    yield {
      type: "completion",
      taskComplete: true,
      summary: lastSessionId ? `OpenCode session: ${lastSessionId}` : "OpenCode session completed",
      ...(finalOutput?.trim() ? { finalOutput } : {}),
      ...(finalUsage ? { usage: finalUsage } : {}),
    };
  }
}

const MODEL_CATALOG_TIMEOUT_MS = 30_000;
const OPENCODE_PERMISSION_REJECTION_PATTERN =
  /\bThe user rejected permission to use this specific tool call\.?/i;

/** Settle with `work`, or reject as soon as `signal` aborts. */
async function beforeAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Compare a configured model with `opencode models <provider>` output. Returns
 * a message only when that catalog lists the provider's models and omits this
 * one; an empty or unreadable catalog proves nothing. Only lines that are
 * themselves valid model ids are trusted, so sandbox output never reaches the
 * message as free text.
 */
function describeUnknownOpenCodeModel(model: string, listing: string): string | undefined {
  const parsed = parseOpenCodeModelId(model);
  if (!parsed) return undefined;
  const known = new Set(
    listing
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => parseOpenCodeModelId(line)?.providerId === parsed.providerId),
  );
  if (known.size === 0 || known.has(model)) return undefined;
  const alias = `${parsed.providerId}/${OPENCODE_MODEL_ALIAS_MARKER}${parsed.modelId}`;
  return `OpenCode does not recognize model "${model}". ${
    known.has(alias)
      ? `Did you mean "${alias}"?`
      : `Choose a model that "opencode models ${parsed.providerId}" lists.`
  }`;
}

const MAX_TOOL_INPUT_CHARS = 4096;
const MAX_TOOL_TEXT_CHARS = 500;
const BULKY_TOOL_FIELDS = new Set([
  "afterFullFileContent",
  "content",
  "diffString",
  "directoryTreeRoot",
  "fileText",
  "parsingResult",
]);

export function parseOpenCodeLine(
  line: string,
  secrets: Array<string | undefined> = [],
): ParsedOpenCodeLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { events: [{ type: "capture_gap", reason: "unsupported_event" }] };
  }
  if (!isRecord(value)) {
    return { events: [{ type: "capture_gap", reason: "unsupported_event" }] };
  }

  const part = isRecord(value.part) ? value.part : null;
  const sessionId =
    typeof value.sessionID === "string"
      ? value.sessionID
      : typeof value.sessionId === "string"
        ? value.sessionId
        : part && typeof part.sessionID === "string"
          ? part.sessionID
          : part && typeof part.sessionId === "string"
            ? part.sessionId
            : undefined;
  const type = typeof value.type === "string" ? value.type : "";
  const messageId = part && typeof part.messageID === "string" ? part.messageID : undefined;

  const text =
    part && typeof part.text === "string"
      ? part.text
      : typeof value.text === "string"
        ? value.text
        : null;
  if (type === "text" && text !== null) {
    return {
      events: text.trim() ? [{ type: "progress", text }] : [],
      sessionId,
      ...(messageId ? { messageId } : {}),
      ...(part && typeof part.id === "string" ? { textPartId: part.id } : {}),
    };
  }

  if (type === "step_start") {
    return { events: [], sessionId, messageId, step: { kind: "start" } };
  }

  if (type === "tool_use") {
    const toolPart = part ?? value;
    const state = isRecord(toolPart.state) ? toolPart.state : null;
    const tool = typeof toolPart.tool === "string" && toolPart.tool.trim() ? toolPart.tool : null;
    // Both CLI generations emit terminal snapshots; v1 uses callID, while
    // the current renderer carries the actual tool identity in id.
    const callId =
      typeof toolPart.callID === "string" && toolPart.callID
        ? toolPart.callID
        : typeof toolPart.id === "string" && toolPart.id
          ? toolPart.id
          : undefined;
    const correlation = callId ? { callId } : {};
    const unsupported: AgentEvent = {
      type: "capture_gap",
      reason: "unsupported_event",
      ...correlation,
    };
    if (!state || !tool || (state.status !== "completed" && state.status !== "error")) {
      return { events: [unsupported], sessionId };
    }
    const events: AgentEvent[] = [];
    if (isRecord(state.input)) {
      events.push({
        type: "tool_use",
        tool,
        ...correlation,
        ...serializeToolInput(state.input, secrets),
      });
    } else {
      events.push(unsupported);
    }
    const output = state.status === "completed" ? state.output : state.error;
    if (typeof output !== "string") {
      if (isRecord(state.input)) events.push(unsupported);
      if (!callId || !isRecord(state.input)) {
        events.push({ type: "capture_gap", reason: "missing_tool_result", ...correlation });
      }
      return { events, sessionId };
    }
    const truncated =
      (state.attachments !== undefined &&
        (!Array.isArray(state.attachments) || state.attachments.length > 0)) ||
      (isRecord(state.metadata) && state.metadata.truncated === true) ||
      (isRecord(state.time) && typeof state.time.compacted === "number");
    if (truncated) events.push(unsupported);
    events.push({
      type: "tool_result",
      tool,
      ...correlation,
      output: redactRunToolText(redactSecrets(output, secrets)),
      status: state.status === "completed" ? "success" : "error",
      ...(truncated ? { captureTruncated: true } : {}),
    });
    return { events, sessionId };
  }

  if (type === "step_finish") {
    const tokensPart = part ?? value;
    const step = {
      messageId,
      step: {
        kind: "finish",
        reason: typeof tokensPart.reason === "string" ? tokensPart.reason : "",
      },
    } satisfies Pick<ParsedOpenCodeLine, "messageId" | "step">;
    const tokens = isRecord(tokensPart.tokens) ? tokensPart.tokens : null;
    const cache = tokens && isRecord(tokens.cache) ? tokens.cache : null;
    const cacheRead = cache?.read ?? 0;
    const cacheWrite = cache?.write ?? 0;
    if (
      !tokens ||
      !isTokenCount(tokens.input) ||
      !isTokenCount(cacheRead) ||
      !isTokenCount(cacheWrite)
    ) {
      return { events: [], sessionId, ...step, usageInvalid: true };
    }
    const inputTokens = tokens.input + cacheRead + cacheWrite;
    if (!isTokenCount(inputTokens)) return { events: [], sessionId, ...step, usageInvalid: true };
    const usage = normalizeMeasuredUsage(inputTokens, tokens.output, tokensPart.cost);
    if (!usage) return { events: [], sessionId, ...step, usageInvalid: true };
    return { events: [], sessionId, ...step, usage };
  }

  if (type === "error") {
    const message = openCodeErrorMessage(value.error ?? value.message);
    const events: AgentEvent[] = message
      ? []
      : [{ type: "capture_gap", reason: "unsupported_event" }];
    events.push({ type: "error", message: message ?? "OpenCode session failed." });
    return {
      events,
      sessionId,
    };
  }

  return { events: [{ type: "capture_gap", reason: "unsupported_event" }], sessionId };
}

function buildOpenCodeAuthEntries(
  options: OpenCodeRunnerAuth,
  modelProviderId: string,
): Record<string, { type: "api"; key: string }> {
  const entries: Record<string, { type: "api"; key: string }> = {};
  const zenSecret = options.credential?.secret;
  if (zenSecret) {
    entries[OPENCODE_ZEN_PROVIDER_ID] = { type: "api", key: zenSecret };
  }
  if (modelProviderId !== OPENCODE_ZEN_PROVIDER_ID) {
    const providerSecret = options.providerCredentials?.[modelProviderId]?.secret;
    if (providerSecret) {
      entries[modelProviderId] = { type: "api", key: providerSecret };
    }
  }
  return entries;
}

function secretForProvider(options: OpenCodeRunnerAuth, providerId: string): string | undefined {
  if (providerId === OPENCODE_ZEN_PROVIDER_ID) {
    return options.credential?.secret || undefined;
  }
  return options.providerCredentials?.[providerId]?.secret || undefined;
}

function missingProviderCredentialError(providerId: string): Error {
  if (providerId === OPENCODE_ZEN_PROVIDER_ID) {
    return new Error("OpenCodeRunner requires an OpenCode Zen API key.");
  }
  return new Error(
    `OpenCodeRunner requires an API key for provider "${providerId}". Add it in Settings before running this model.`,
  );
}

function openCodeErrorMessage(error: unknown): string | undefined {
  if (typeof error === "string" && error.trim()) return error;
  if (isRecord(error)) {
    if (typeof error.message === "string" && error.message.trim()) return error.message;
    if (
      isRecord(error.data) &&
      typeof error.data.message === "string" &&
      error.data.message.trim()
    ) {
      return error.data.message;
    }
  }
  return undefined;
}

type ToolCapture = { truncated: boolean };

export function serializeToolInput(
  input: unknown,
  secrets: Array<string | undefined>,
): Pick<Extract<AgentEvent, { type: "tool_use" }>, "input" | "captureTruncated"> {
  const capture = { truncated: false };
  const compactInput = compactToolValue(input ?? {}, secrets, capture);
  const json = redactRunToolText(
    redactSecrets(
      typeof compactInput === "string" ? compactInput : JSON.stringify(compactInput),
      secrets,
    ),
  );
  if (json.length > MAX_TOOL_INPUT_CHARS) capture.truncated = true;
  return {
    input:
      json.length <= MAX_TOOL_INPUT_CHARS
        ? json
        : `${json.slice(0, MAX_TOOL_INPUT_CHARS - 15)}…[truncated]`,
    ...(capture.truncated ? { captureTruncated: true } : {}),
  };
}

function compactToolValue(
  value: unknown,
  secrets: Array<string | undefined>,
  capture: ToolCapture,
  depth = 0,
): unknown {
  if (typeof value === "string") {
    return truncateToolText(redactRunToolText(redactSecrets(value, secrets)), capture);
  }
  if (Array.isArray(value)) {
    if (depth > 4) return value;
    if (value.length > 20) capture.truncated = true;
    return value.slice(0, 20).map((item) => compactToolValue(item, secrets, capture, depth + 1));
  }
  if (!isRecord(value) || depth > 4) return value;

  const compacted: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (BULKY_TOOL_FIELDS.has(key)) {
      capture.truncated = true;
      continue;
    }
    compacted[key] = compactToolValue(nested, secrets, capture, depth + 1);
  }
  return compacted;
}

function truncateToolText(value: string, capture: ToolCapture): string {
  if (value.length <= MAX_TOOL_TEXT_CHARS) return value;
  capture.truncated = true;
  return `${value.slice(0, MAX_TOOL_TEXT_CHARS)}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
