import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { Daytona, DaytonaNotFoundError } from "@daytona/sdk";

import { SandboxLogBuffer, shellEnvPrefix, shellJoin, shellQuote } from "./command";
import { sandboxAcquisitionLabels, sandboxAcquisitionName } from "./acquisition-identity";
import { FileBackedDetachedCommand, fileBackedCommandLauncher } from "./detached-command";
import { observeUntilAbort } from "@/lib/observe-until-abort";
import {
  confirmKill,
  deferred,
  finalizeSandboxAcquisition,
  logHandleStopFailure,
} from "./lifecycle";
import {
  outboundWebSocketTrace,
  type OutboundWebSocketFailure,
  type OutboundWebSocketTrace,
} from "./outbound-websocket";
import type {
  CreateDetachedSandboxInput,
  CreateSessionSandboxInput,
  DetachedSandboxCommand,
  DetachedSandboxHandle,
  RunningSandboxSummary,
  SandboxAcquisitionIdentity,
  SandboxCommandResult,
  SandboxConnection,
  SandboxExecHandle,
  SandboxExecOptions,
  SandboxHandle,
  SandboxProviderDriver,
} from "./types";

const REPO_PATH = "/home/daytona/wallie/repo";
const HOME_PATH = "/home/daytona";
const DETACHED_START_TIMEOUT_SECONDS = 30;
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const MAX_CREATE_TIMEOUT_SECONDS = 30 * 60;
const DAYTONA_CLOUD_API_URL = "https://app.daytona.io/api";
const BUFFERED_REQUEST_TIMEOUT_MS = 30_000;
const BUFFERED_CLEANUP_TIMEOUT_MS = 5_000;
/** How long every status request of a followed command may fail before it is given up. */
const STATUS_OUTAGE_LIMIT_MS = 60_000;

const COMMAND_ROUTE = "GET /process/session/{sessionId}/command/{commandId}";
const COMMAND_LOG_ROUTE = `${COMMAND_ROUTE}/logs`;
const OPERATION_ROUTES = {
  "session create": "POST /process/session",
  "session delete": "DELETE /process/session/{sessionId}",
  "command submit": "POST /process/session/{sessionId}/exec",
  "command status": COMMAND_ROUTE,
  "command output": COMMAND_LOG_ROUTE,
  "command log preview": "GET /sandbox/{sandboxId}/ports/{port}/preview-url",
  "command log WebSocket": COMMAND_LOG_ROUTE,
  "command log WebSocket upgrade": COMMAND_LOG_ROUTE,
  "command log WebSocket midstream": COMMAND_LOG_ROUTE,
} as const;

type DaytonaConnection = Extract<SandboxConnection, { provider: "daytona" }>;
type DaytonaOperation = keyof typeof OPERATION_ROUTES;

const cloudflareRuntime =
  typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair === "function";
const bufferedRequest = new AsyncLocalStorage<{ signal: AbortSignal; noRedirect: boolean }>();
const createAxios = Daytona.createAxiosInstance.bind(Daytona);
Daytona.createAxiosInstance = () => {
  const client = createAxios();
  if (cloudflareRuntime) client.defaults.adapter = "fetch";
  client.interceptors.request.use((config) => {
    const scope = bufferedRequest.getStore();
    if (!scope) return config;
    config.signal = scope.signal;
    if (scope.noRedirect) {
      config.maxRedirects = 0;
      config.fetchOptions = { ...config.fetchOptions, redirect: "manual" };
    }
    return config;
  });
  return client;
};

function daytonaOperationError(
  operation: DaytonaOperation,
  error?: unknown,
  socket?: OutboundWebSocketFailure,
): Error {
  const status =
    socket?.status ??
    (error && typeof error === "object" && "statusCode" in error ? error.statusCode : undefined);
  const code = socket?.closeCode;
  const detail: string[] = [OPERATION_ROUTES[operation]];
  if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
    detail.push(`HTTP ${status}`);
  }
  if (code !== undefined && Number.isInteger(code) && code >= 1000 && code <= 4999) {
    detail.push(`close ${code}`);
  }
  const name = error instanceof Error ? error.name : "DaytonaError";
  const action = name === "TimeoutError" || name === "DaytonaTimeoutError" ? "timed out" : "failed";
  const failure = new Error(`Daytona ${operation} ${action} (${detail.join("; ")}).`);
  failure.name = name;
  return failure;
}

async function daytonaCall<T>(
  operation: DaytonaOperation,
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    if (!signal) return await run();
    // Long output can take a while to download, so only the caller or the deadline ends it.
    const requestSignal =
      operation === "command output"
        ? signal
        : AbortSignal.any([signal, AbortSignal.timeout(BUFFERED_REQUEST_TIMEOUT_MS)]);
    return await bufferedRequest.run(
      { signal: requestSignal, noRedirect: operation === "command submit" },
      () => observeUntilAbort(requestSignal, run),
    );
  } catch (error) {
    signal?.throwIfAborted();
    throw daytonaOperationError(operation, error);
  }
}

/** Whether Daytona answered about the command, and not only failed or throttled the request. */
function isRefusedRequest(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("statusCode" in error)) return false;
  const { statusCode } = error;
  if (statusCode === 408 || statusCode === 429) return false;
  return typeof statusCode === "number" && statusCode >= 400 && statusCode <= 499;
}

function sessionCommand(cmd: string, args: string[], opts: SandboxExecOptions): string {
  return `cd ${shellQuote(opts.cwd ?? REPO_PATH)} && ${shellEnvPrefix(opts.env)}${shellJoin(cmd, args)}`;
}

function createClient(connection: DaytonaConnection): Daytona {
  return new Daytona({
    apiKey: connection.credentials.apiKey,
    apiUrl: connection.credentials.apiUrl ?? DAYTONA_CLOUD_API_URL,
    target: connection.credentials.target,
    ...(cloudflareRuntime ? { useDeprecatedPolling: true, otelEnabled: false } : {}),
  });
}

class DaytonaSandboxHandle implements SandboxHandle {
  readonly repoPath = REPO_PATH;
  private stopped = false;

  constructor(
    private readonly client: Daytona,
    private readonly sandbox: Awaited<ReturnType<Daytona["create"]>>,
    private readonly timeoutMs: number,
  ) {}

  get id(): string {
    return this.sandbox.id;
  }

  private async submitSessionCommand(sessionId: string, command: string, signal?: AbortSignal) {
    const response = await daytonaCall(
      "command submit",
      () =>
        this.sandbox.process.executeSessionCommand(sessionId, {
          command,
          runAsync: true,
          suppressInputEcho: true,
        }),
      signal,
    );
    if (typeof response.cmdId !== "string" || !response.cmdId) {
      throw daytonaOperationError("command submit");
    }
    return response.cmdId;
  }

  async execBuffered(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxCommandResult> {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    signal.throwIfAborted();
    const command = sessionCommand(cmd, args, opts);
    const sessionId = `wallie-${randomUUID()}`;
    const process = this.sandbox.process;
    let result: SandboxCommandResult;
    try {
      await daytonaCall("session create", () => process.createSession(sessionId), signal);
      const commandId = await this.submitSessionCommand(sessionId, command, signal);
      for (let pollMs = 250; ; pollMs = Math.min(pollMs * 2, 2_000)) {
        const status = await daytonaCall(
          "command status",
          () => process.getSessionCommand(sessionId, commandId),
          signal,
        );
        if (!status) throw daytonaOperationError("command status");
        const { exitCode } = status;
        if (exitCode === undefined || exitCode === null) {
          await delay(pollMs, undefined, { signal });
          continue;
        }
        if (!Number.isInteger(exitCode)) throw daytonaOperationError("command status");
        const { stdout, stderr } = await daytonaCall(
          "command output",
          () => process.getSessionCommandLogs(sessionId, commandId),
          signal,
        );
        result = { exitCode, stdout: stdout ?? "", stderr: stderr ?? "" };
        break;
      }
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      await daytonaCall(
        "session delete",
        () => process.deleteSession(sessionId),
        AbortSignal.timeout(BUFFERED_CLEANUP_TIMEOUT_MS),
      ).catch(() => undefined);
    }
    signal.throwIfAborted();
    return result;
  }

  async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    const sessionId = `wallie-${randomUUID()}`;
    const logs = new SandboxLogBuffer();
    const command = sessionCommand(cmd, args, opts);
    const process = this.sandbox.process;

    await daytonaCall("session create", () => process.createSession(sessionId));
    let commandId: string;
    try {
      commandId = await this.submitSessionCommand(sessionId, command);
    } catch (error) {
      await process.deleteSession(sessionId).catch(() => undefined);
      throw error;
    }

    const killed = new AbortController();
    const socket: OutboundWebSocketTrace = {};
    const finished = outboundWebSocketTrace
      .run(socket, () =>
        process.getSessionCommandLogs(
          sessionId,
          commandId,
          (data) => logs.push({ data, stream: "stdout" }),
          (data) => logs.push({ data, stream: "stderr" }),
        ),
      )
      .catch((error: unknown) => {
        // A socket lost after it opened says nothing about the command, however it ended.
        if (socket.failure?.phase === "midstream") return;
        const operation = socket.failure
          ? (`command log WebSocket ${socket.failure.phase}` as const)
          : cloudflareRuntime && !socket.started
            ? "command log preview"
            : "command log WebSocket";
        throw daytonaOperationError(operation, error, socket.failure);
      })
      .then(async () => {
        if (socket.failure && !killed.signal.aborted) {
          console.warn(
            daytonaOperationError(
              `command log WebSocket ${socket.failure.phase}`,
              undefined,
              socket.failure,
            ).message,
          );
        }
        // The stream ends when its socket closes, which can be before the command
        // exits. Deleting the session would then kill it, so wait for an exit code.
        const deadline = AbortSignal.timeout(this.timeoutMs);
        const waiting = AbortSignal.any([killed.signal, deadline]);
        let exitCode: number | undefined;
        // The outage that dropped the socket can also fail the next status requests.
        // Bound the outage by time: a request that hangs takes 30 s to fail, a refused one no time.
        let failingSince: number | undefined;
        for (let pollMs = 250; ; pollMs = Math.min(pollMs * 2, 2_000)) {
          let refused = false;
          try {
            const status = await daytonaCall(
              "command status",
              () =>
                process.getSessionCommand(sessionId, commandId).catch((error: unknown) => {
                  refused = isRefusedRequest(error);
                  throw error;
                }),
              waiting,
            );
            failingSince = undefined;
            // The API omits the exit code, or sends null, while the command runs.
            exitCode = status?.exitCode ?? undefined;
          } catch (error) {
            waiting.throwIfAborted();
            failingSince ??= performance.now();
            if (refused || performance.now() - failingSince >= STATUS_OUTAGE_LIMIT_MS) throw error;
          }
          if (exitCode !== undefined) break;
          await delay(pollMs, undefined, { signal: waiting }).catch(() => waiting.throwIfAborted());
        }
        // Long output can take a while to download, so only a kill or the deadline ends it.
        const output = await daytonaCall("command output", () =>
          observeUntilAbort(waiting, () => process.getSessionCommandLogs(sessionId, commandId)),
        );
        const { stderr = "", stdout = "" } = output;
        logs.complete({ stderr, stdout });
        return { exitCode, stderr, stdout };
      });
    // The answer to a kill ends the wait even when the log stream stays open.
    const stopped = deferred<SandboxCommandResult>();
    const result = Promise.race([finished, stopped.promise])
      .catch((error: unknown) => {
        // A kill can end the stream before the provider answers it.
        if (killed.signal.aborted) return stopped.promise;
        throw error;
      })
      .finally(async () => {
        logs.close();
        if (!killed.signal.aborted) await process.deleteSession(sessionId).catch(() => undefined);
      });

    const kill = async () => {
      killed.abort();
      try {
        await confirmKill(() =>
          process.deleteSession(sessionId).catch((error: unknown) => {
            if (!(error instanceof DaytonaNotFoundError)) {
              throw daytonaOperationError("session delete", error);
            }
          }),
        );
      } catch (error) {
        logs.close(error as Error);
        stopped.reject(error);
        throw error;
      }
      stopped.resolve({ exitCode: 137, stderr: "", stdout: "" });
    };
    const abort = () => void kill().catch(() => undefined);
    if (opts.signal?.aborted) abort();
    else opts.signal?.addEventListener("abort", abort, { once: true });
    void result
      .finally(() => opts.signal?.removeEventListener("abort", abort))
      .catch(() => undefined);
    const exitCode = result.then((value) => value.exitCode);
    void exitCode.catch(() => undefined);

    return {
      exitCode,
      kill,
      logs: () => logs.stream(),
      output: async () => {
        const value = await result;
        return { stderr: value.stderr, stdout: value.stdout };
      },
    };
  }

  async writeFile(
    path: string,
    data: string | Buffer,
    opts: { mode?: number } = {},
  ): Promise<void> {
    const content = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    await this.sandbox.fs.uploadFile(content, path);
    if (opts.mode !== undefined) {
      const result = await this.sandbox.process.executeCommand(
        `chmod ${shellQuote(opts.mode.toString(8))} ${shellQuote(path)}`,
      );
      if (result.exitCode !== 0) throw new Error(result.result || "Failed to set file mode.");
    }
  }

  async readFile(path: string): Promise<string | null> {
    try {
      return (await this.sandbox.fs.downloadFile(path)).toString("utf8");
    } catch (error) {
      if (error instanceof DaytonaNotFoundError) return null;
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    try {
      await this.sandbox.delete(60, true);
    } catch (error) {
      // The sandbox may already have been destroyed by its TTL.
      if (!(error instanceof DaytonaNotFoundError)) logHandleStopFailure("daytona", this.id, error);
    } finally {
      await this[Symbol.asyncDispose]();
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.client[Symbol.asyncDispose]();
  }
}

export async function createDaytonaSessionSandbox(
  input: CreateSessionSandboxInput,
  connection: DaytonaConnection,
): Promise<SandboxHandle> {
  const client = createClient(connection);
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let sandbox: Awaited<ReturnType<Daytona["create"]>>;
  try {
    sandbox = await client.create(
      {
        autoStopInterval: 0,
        ephemeral: true,
        envVars: { CI: "1", GH_TOKEN: input.installationToken },
        image: "node:22-bookworm",
        labels: {
          wallie_owner_id: input.ownerId ?? input.sessionId,
          wallie_session_id: input.sessionId,
          ...(input.acquisition ? sandboxAcquisitionLabels(input.acquisition) : {}),
          wallie_workspace_id: input.workspaceId ?? input.sessionId,
        },
        ...(input.acquisition ? { name: sandboxAcquisitionName(input.acquisition) } : {}),
        resources: { cpu: 2, disk: 10, memory: 4 },
        ttlMinutes: Math.ceil(timeoutMs / 60_000) + 10,
      },
      {
        timeout: Math.min(MAX_CREATE_TIMEOUT_SECONDS, Math.max(60, Math.ceil(timeoutMs / 1000))),
      },
    );
  } catch (error) {
    await client[Symbol.asyncDispose]();
    throw error;
  }

  const handle = new DaytonaSandboxHandle(client, sandbox, timeoutMs);
  return finalizeSandboxAcquisition({
    handle,
    provider: "daytona",
    repoAlreadyCloned: false,
    request: input,
  });
}

export async function validateDaytonaConnection(connection: DaytonaConnection) {
  const client = createClient(connection);
  try {
    const iterator = client.list({ limit: 1 });
    await iterator.next();
    return { ok: true as const };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false as const,
      rejected: daytonaSandboxDriver.isCredentialRefusal(error),
    };
  } finally {
    await client[Symbol.asyncDispose]();
  }
}

export async function listRunningDaytonaSandboxes(
  connection: DaytonaConnection,
  options: { workspaceId?: string } = {},
): Promise<RunningSandboxSummary[]> {
  const client = createClient(connection);
  try {
    const sandboxes: RunningSandboxSummary[] = [];
    for await (const sandbox of client.list({
      labels: options.workspaceId ? { wallie_workspace_id: options.workspaceId } : undefined,
      limit: 100,
    })) {
      const status = String(sandbox.state ?? "").toLowerCase();
      if (status !== "started" && status !== "starting" && status !== "pending") continue;
      sandboxes.push({
        createdAt: sandbox.createdAt ? Date.parse(sandbox.createdAt) : Date.now(),
        id: sandbox.id,
        status: status === "started" ? "running" : "pending",
      });
    }
    return sandboxes;
  } finally {
    await client[Symbol.asyncDispose]();
  }
}

async function findDaytonaAcquisition(
  identity: SandboxAcquisitionIdentity,
  connection: DaytonaConnection,
) {
  const name = sandboxAcquisitionName(identity);
  const labels = sandboxAcquisitionLabels(identity);
  const client = createClient(connection);
  try {
    const sandbox = await client.get(name);
    if (
      sandbox.name !== name ||
      sandbox.labels.wallie_acquisition_id !== labels.wallie_acquisition_id ||
      sandbox.labels.wallie_workspace_id !== labels.wallie_workspace_id
    ) {
      throw new Error("Sandbox acquisition lookup returned a different owner.");
    }
    return [sandbox.id];
  } catch (error) {
    if (error instanceof DaytonaNotFoundError) return [];
    throw error;
  } finally {
    await client[Symbol.asyncDispose]();
  }
}

export async function stopDaytonaSandboxById(
  sandboxId: string,
  connection: DaytonaConnection,
): Promise<void> {
  const client = createClient(connection);
  try {
    const sandbox = await client.get(sandboxId);
    await client.delete(sandbox, 60, true);
  } catch (error) {
    if (!(error instanceof DaytonaNotFoundError)) throw error;
  } finally {
    await client[Symbol.asyncDispose]();
  }
}

export async function hasRecoverableDaytonaSandboxSource(
  sandboxId: string,
  connection: DaytonaConnection,
): Promise<boolean> {
  const client = createClient(connection);
  try {
    // Stopped and archived sandboxes retain their files. Only absence releases ownership.
    await client.get(sandboxId);
    return true;
  } catch (error) {
    if (error instanceof DaytonaNotFoundError) return false;
    throw error;
  } finally {
    await client[Symbol.asyncDispose]();
  }
}

class DaytonaDetachedSandboxHandle implements DetachedSandboxHandle {
  readonly homePath = HOME_PATH;
  private closed = false;

  constructor(
    private readonly client: Daytona,
    private readonly sandbox: Awaited<ReturnType<Daytona["create"]>>,
  ) {}

  get id(): string {
    return this.sandbox.id;
  }

  async startCommand(input: {
    args: string[];
    cmd: string;
    cwd: string;
    env: Record<string, string>;
  }): Promise<DetachedSandboxCommand> {
    const { commandId, script } = fileBackedCommandLauncher(input);
    const result = await this.sandbox.process.executeCommand(
      script,
      input.cwd,
      input.env,
      DETACHED_START_TIMEOUT_SECONDS,
    );
    if (result.exitCode !== 0) throw new Error(result.result || "Failed to start the command.");
    return this.trackCommand(commandId);
  }

  async getCommand(commandId: string): Promise<DetachedSandboxCommand> {
    return this.trackCommand(commandId);
  }

  async readFile(path: string): Promise<string | null> {
    try {
      return (await this.sandbox.fs.downloadFile(path)).toString("utf8");
    } catch (error) {
      if (error instanceof DaytonaNotFoundError) return null;
      throw error;
    }
  }

  async stop(): Promise<void> {
    try {
      await this.sandbox.delete(60, true);
    } catch (error) {
      if (!(error instanceof DaytonaNotFoundError)) throw error;
    } finally {
      await this.close();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.client[Symbol.asyncDispose]();
  }

  private trackCommand(commandId: string): DetachedSandboxCommand {
    return new FileBackedDetachedCommand(commandId, (path) => this.readFile(path));
  }
}

async function createDaytonaDetachedSandbox(
  input: CreateDetachedSandboxInput,
  connection: DaytonaConnection,
): Promise<DetachedSandboxHandle> {
  const client = createClient(connection);
  try {
    const sandbox = await client.create(
      {
        autoStopInterval: 0,
        ephemeral: true,
        envVars: input.env(HOME_PATH),
        image: "node:22-bookworm",
        labels: input.labels,
        resources: { cpu: 2, disk: 10, memory: 4 },
        ttlMinutes: Math.ceil(input.timeoutMs / 60_000),
      },
      { timeout: 60 },
    );
    return new DaytonaDetachedSandboxHandle(client, sandbox);
  } catch (error) {
    await client[Symbol.asyncDispose]();
    throw error;
  }
}

async function attachDaytonaDetachedSandbox(
  sandboxId: string,
  connection: DaytonaConnection,
): Promise<DetachedSandboxHandle> {
  const client = createClient(connection);
  try {
    return new DaytonaDetachedSandboxHandle(client, await client.get(sandboxId));
  } catch (error) {
    await client[Symbol.asyncDispose]();
    throw error;
  }
}

export const daytonaSandboxDriver: SandboxProviderDriver<DaytonaConnection> = {
  isCredentialRefusal: (error) =>
    error instanceof Error &&
    "statusCode" in error &&
    (error.statusCode === 401 || error.statusCode === 403),
  create: createDaytonaSessionSandbox,
  createUtility: async (input, connection) => {
    const client = createClient(connection);
    let handle: DaytonaSandboxHandle | undefined;
    try {
      const sandbox = await client.create(
        {
          image: "node:22-bookworm",
          ephemeral: true,
          autoStopInterval: 0,
          ttlMinutes: Math.ceil(input.timeoutMs / 60_000) + 10,
          labels: {
            wallie_owner_id: input.ownerId,
            wallie_workspace_id: input.workspaceId,
            ...(input.acquisition ? sandboxAcquisitionLabels(input.acquisition) : {}),
          },
          ...(input.acquisition ? { name: sandboxAcquisitionName(input.acquisition) } : {}),
          resources: { cpu: 2, disk: 10, memory: 4 },
        },
        { timeout: 60 },
      );
      handle = new DaytonaSandboxHandle(client, sandbox, input.timeoutMs);
      await input.onSandboxCreated({ provider: "daytona", sandboxId: handle.id });
      input.signal?.throwIfAborted();
      return handle;
    } catch (error) {
      if (handle) await handle.stop();
      else await client[Symbol.asyncDispose]();
      throw error;
    }
  },
  createDetached: createDaytonaDetachedSandbox,
  attachDetached: attachDaytonaDetachedSandbox,
  findAcquisition: findDaytonaAcquisition,
  listRunning: listRunningDaytonaSandboxes,
  hasRecoverableSource: hasRecoverableDaytonaSandboxSource,
  stopById: stopDaytonaSandboxById,
  validate: validateDaytonaConnection,
};
