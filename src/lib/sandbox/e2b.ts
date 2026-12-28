import {
  CommandExitError,
  FileNotFoundError,
  Sandbox,
  SandboxNotFoundError,
  type SandboxOpts,
} from "e2b";

import { SandboxLogBuffer, shellJoin, shellQuote } from "./command";
import { sandboxAcquisitionLabels } from "./acquisition-identity";
import { FileBackedDetachedCommand, fileBackedCommandLauncher } from "./detached-command";
import {
  confirmKill,
  deferred,
  finalizeSandboxAcquisition,
  logHandleStopFailure,
} from "./lifecycle";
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

const REPO_PATH = "/home/user/wallie/repo";
const HOME_PATH = "/home/user";
const DETACHED_START_TIMEOUT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 30 * 60_000;

type E2BConnection = Extract<SandboxConnection, { provider: "e2b" }>;

class E2BSandboxHandle implements SandboxHandle {
  readonly repoPath = REPO_PATH;
  private stopped = false;

  constructor(private readonly sandbox: Sandbox) {}

  get id(): string {
    return this.sandbox.sandboxId;
  }

  async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    const logs = new SandboxLogBuffer();
    const command = await this.sandbox.commands.run(shellJoin(cmd, args), {
      background: true,
      cwd: opts.cwd ?? REPO_PATH,
      envs: opts.env,
      onStderr: (data) => logs.push({ data, stream: "stderr" }),
      onStdout: (data) => logs.push({ data, stream: "stdout" }),
      timeoutMs: 0,
    });

    // The answer to a kill ends the wait even when the command's stream stays open.
    const stopped = deferred<SandboxCommandResult>();
    let killing = false;
    const result = Promise.race([command.wait(), stopped.promise])
      .catch((error: unknown) => {
        if (error instanceof CommandExitError) {
          return {
            exitCode: error.exitCode,
            stderr: error.stderr,
            stdout: error.stdout,
          };
        }
        // A kill can end the stream before the provider answers it.
        if (killing) return stopped.promise;
        throw error;
      })
      .finally(() => logs.close());

    const kill = async () => {
      killing = true;
      try {
        await confirmKill(() => command.kill());
      } catch (error) {
        logs.close(error as Error);
        stopped.reject(error);
        throw error;
      }
      stopped.resolve({ exitCode: 137, stderr: command.stderr, stdout: command.stdout });
    };
    const abort = () => void kill().catch(() => undefined);
    if (opts.signal?.aborted) abort();
    else opts.signal?.addEventListener("abort", abort, { once: true });
    void result
      .finally(() => opts.signal?.removeEventListener("abort", abort))
      .catch(() => undefined);
    // Callers drain logs before awaiting exitCode, so a dropped E2B stream can
    // reject it first. Handle it here as well; awaiting exitCode still observes
    // the error, but the worker no longer exits on an unhandled rejection.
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
    const content =
      typeof data === "string"
        ? data
        : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
    await this.sandbox.files.write(path, content);
    if (opts.mode !== undefined) {
      const result = await this.sandbox.commands.run(
        `chmod ${shellQuote(opts.mode.toString(8))} ${shellQuote(path)}`,
      );
      if (result.exitCode !== 0) throw new Error(result.stderr || "Failed to set file mode.");
    }
  }

  async readFile(path: string): Promise<string | null> {
    try {
      return await this.sandbox.files.read(path);
    } catch (error) {
      if (error instanceof FileNotFoundError) return null;
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    try {
      // Resolves false for a sandbox that already reached its timeout.
      await this.sandbox.kill();
    } catch (error) {
      logHandleStopFailure("e2b", this.id, error);
    }
  }
}

// E2B fixes CPU and memory when a template is built, so a workspace sizes its
// sandboxes by naming a template rather than by passing resources here.
function createE2BSandbox(connection: E2BConnection, options: SandboxOpts): Promise<Sandbox> {
  const { template } = connection.credentials;
  return template ? Sandbox.create(template, options) : Sandbox.create(options);
}

export async function createE2BSessionSandbox(
  input: CreateSessionSandboxInput,
  connection: E2BConnection,
): Promise<SandboxHandle> {
  const sandbox = await createE2BSandbox(connection, {
    apiKey: connection.credentials.apiKey,
    envs: { CI: "1", GH_TOKEN: input.installationToken },
    lifecycle: { onTimeout: "kill" },
    metadata: {
      wallie_owner_id: input.ownerId ?? input.sessionId,
      wallie_session_id: input.sessionId,
      ...(input.acquisition ? sandboxAcquisitionLabels(input.acquisition) : {}),
      wallie_workspace_id: input.workspaceId ?? input.sessionId,
    },
    signal: input.signal,
    timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const handle = new E2BSandboxHandle(sandbox);
  return finalizeSandboxAcquisition({
    handle,
    provider: "e2b",
    repoAlreadyCloned: false,
    request: input,
  });
}

export async function validateE2BConnection(connection: E2BConnection) {
  try {
    await Sandbox.list({ apiKey: connection.credentials.apiKey, limit: 1 }).nextItems();
    return { ok: true as const };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false as const,
      // The SDK reports a 403 (a blocked team) only as the start of the message.
      rejected:
        e2bSandboxDriver.isCredentialRefusal(error) ||
        (error instanceof Error && error.message.startsWith("403: ")),
    };
  }
}

export async function listRunningE2BSandboxes(
  connection: E2BConnection,
  options: { workspaceId?: string } = {},
): Promise<RunningSandboxSummary[]> {
  const paginator = Sandbox.list({
    apiKey: connection.credentials.apiKey,
    query: {
      metadata: options.workspaceId ? { wallie_workspace_id: options.workspaceId } : undefined,
      state: ["running", "paused"],
    },
  });
  const result: RunningSandboxSummary[] = [];
  while (paginator.hasNext) {
    for (const sandbox of await paginator.nextItems()) {
      result.push({
        createdAt: sandbox.startedAt.getTime(),
        id: sandbox.sandboxId,
        status: sandbox.state,
      });
    }
  }
  return result;
}

async function findE2BAcquisition(identity: SandboxAcquisitionIdentity, connection: E2BConnection) {
  const metadata = sandboxAcquisitionLabels(identity);
  const paginator = Sandbox.list({
    apiKey: connection.credentials.apiKey,
    limit: 10,
    query: { metadata, state: ["running", "paused"] },
  });
  const matches = await paginator.nextItems();
  if (paginator.hasNext) throw new Error("Sandbox acquisition lookup exceeded its result limit.");
  return matches
    .filter(
      ({ metadata: candidate }) =>
        candidate.wallie_acquisition_id === metadata.wallie_acquisition_id &&
        candidate.wallie_workspace_id === metadata.wallie_workspace_id,
    )
    .map(({ sandboxId }) => sandboxId);
}

export async function stopE2BSandboxById(
  sandboxId: string,
  connection: E2BConnection,
): Promise<void> {
  // The direct destroy API returns false for an already-gone sandbox and
  // propagates other errors; connecting first would unnecessarily resume it.
  await Sandbox.kill(sandboxId, { apiKey: connection.credentials.apiKey });
}

export async function hasRecoverableE2BSandboxSource(
  sandboxId: string,
  connection: E2BConnection,
): Promise<boolean> {
  try {
    // getInfo observes paused sandboxes without resuming them.
    await Sandbox.getInfo(sandboxId, { apiKey: connection.credentials.apiKey });
    return true;
  } catch (error) {
    if (error instanceof SandboxNotFoundError) return false;
    throw error;
  }
}

class E2BDetachedSandboxHandle implements DetachedSandboxHandle {
  readonly homePath = HOME_PATH;

  constructor(private readonly sandbox: Sandbox) {}

  get id(): string {
    return this.sandbox.sandboxId;
  }

  async startCommand(input: {
    args: string[];
    cmd: string;
    cwd: string;
    env: Record<string, string>;
  }): Promise<DetachedSandboxCommand> {
    const { commandId, script } = fileBackedCommandLauncher(input);
    try {
      // A non-zero exit rejects with CommandExitError rather than resolving.
      await this.sandbox.commands.run(script, {
        cwd: input.cwd,
        envs: input.env,
        timeoutMs: DETACHED_START_TIMEOUT_MS,
      });
    } catch (error) {
      if (error instanceof CommandExitError) {
        throw new Error(error.stderr || "Failed to start the command.", { cause: error });
      }
      throw error;
    }
    return this.trackCommand(commandId);
  }

  async getCommand(commandId: string): Promise<DetachedSandboxCommand> {
    return this.trackCommand(commandId);
  }

  async readFile(path: string): Promise<string | null> {
    try {
      return await this.sandbox.files.read(path);
    } catch (error) {
      if (error instanceof FileNotFoundError) return null;
      throw error;
    }
  }

  async stop(): Promise<void> {
    await this.sandbox.kill();
  }

  async close(): Promise<void> {
    // The E2B SDK holds no connection between calls.
  }

  private trackCommand(commandId: string): DetachedSandboxCommand {
    return new FileBackedDetachedCommand(commandId, (path) => this.readFile(path));
  }
}

// Detached sandboxes start from E2B's base template, not the connection's
// custom template: their one command expects the base image's Node and npm.
async function createE2BDetachedSandbox(
  input: CreateDetachedSandboxInput,
  connection: E2BConnection,
): Promise<DetachedSandboxHandle> {
  const sandbox = await Sandbox.create({
    apiKey: connection.credentials.apiKey,
    envs: input.env(HOME_PATH),
    lifecycle: { onTimeout: "kill" },
    metadata: input.labels,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
  return new E2BDetachedSandboxHandle(sandbox);
}

async function attachE2BDetachedSandbox(
  sandboxId: string,
  connection: E2BConnection,
): Promise<DetachedSandboxHandle> {
  return new E2BDetachedSandboxHandle(
    await Sandbox.connect(sandboxId, { apiKey: connection.credentials.apiKey }),
  );
}

export const e2bSandboxDriver: SandboxProviderDriver<E2BConnection> = {
  // The SDK reports a 401 only through this error's name.
  isCredentialRefusal: (error) => error instanceof Error && error.name === "AuthenticationError",
  create: createE2BSessionSandbox,
  createUtility: async (input, connection) => {
    const sandbox = await createE2BSandbox(connection, {
      apiKey: connection.credentials.apiKey,
      lifecycle: { onTimeout: "kill" },
      metadata: {
        wallie_owner_id: input.ownerId,
        wallie_workspace_id: input.workspaceId,
        ...(input.acquisition ? sandboxAcquisitionLabels(input.acquisition) : {}),
      },
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    const handle = new E2BSandboxHandle(sandbox);
    try {
      await input.onSandboxCreated({ provider: "e2b", sandboxId: handle.id });
      input.signal?.throwIfAborted();
      return handle;
    } catch (error) {
      await handle.stop();
      throw error;
    }
  },
  createDetached: createE2BDetachedSandbox,
  attachDetached: attachE2BDetachedSandbox,
  findAcquisition: findE2BAcquisition,
  listRunning: listRunningE2BSandboxes,
  hasRecoverableSource: hasRecoverableE2BSandboxSource,
  stopById: stopE2BSandboxById,
  validate: validateE2BConnection,
};
