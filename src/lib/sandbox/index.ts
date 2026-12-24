import type {
  CreateDetachedSandboxInput,
  CreateSessionSandboxInput,
  CreateUtilitySandboxInput,
  DetachedSandboxHandle,
  RunningSandboxSummary,
  SandboxAcquisitionIdentity,
  SandboxConnection,
  SandboxHandle,
  SandboxImplementation,
  SandboxProviderDriver,
} from "./types";
import { redactSecrets } from "./command";
import { SandboxCheckpointRecoveryError } from "./checkout";
import { SandboxCredentialsRefusedError } from "./credentials-refused";
import { runBoundedSandboxProviderOperation, SandboxProviderDeadlineError } from "./lifecycle";
import {
  getSandboxProviderContract,
  loadSandboxProviderDriver,
  listSandboxProviders,
} from "./provider-contract";

export type {
  AgentProvider,
  CreateSessionSandboxInput,
  CreateUtilitySandboxInput,
  DaytonaSandboxCredentials,
  E2BSandboxCredentials,
  RunningSandboxSummary,
  SandboxCheckoutMode,
  SandboxConnection,
  SandboxExecHandle,
  SandboxExecOptions,
  SandboxHandle,
  SandboxImplementation,
  SandboxLogEntry,
  SandboxProvider,
  SandboxProviderDriver,
  VercelSandboxCredentials,
} from "./types";
const IMPLEMENTATIONS = [...listSandboxProviders(), "fake"] as const;

export async function createUtilitySandbox(
  input: CreateUtilitySandboxInput,
  connection: SandboxConnection,
): Promise<SandboxHandle> {
  return acquireUtilitySandbox(input, connection, async (request) =>
    (await loadProviderDriver(connection)).createUtility(request, connection),
  );
}

/**
 * How long a detached sandbox may take to boot. Daytona's own create call
 * times out after 60 seconds, so this leaves it room to finish or fail first.
 */
export const DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS = 90_000;
/** How long reattaching to a running detached sandbox may take. */
export const DETACHED_SANDBOX_ATTACH_TIMEOUT_MS = 30_000;

/**
 * Boot a short-lived sandbox for one detached command that later requests
 * follow with `attachDetachedSandbox`. Provider errors pass through unchanged.
 * A provider that hangs fails with `SandboxProviderDeadlineError` after
 * `DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS`; a sandbox that still arrives after
 * that is stopped.
 */
export async function createDetachedSandbox(
  input: CreateDetachedSandboxInput,
  connection: SandboxConnection,
): Promise<DetachedSandboxHandle> {
  return runBoundedSandboxProviderOperation({
    onLateSuccess: (sandbox) => sandbox.stop(),
    operation: "acquire",
    provider: connection.provider,
    run: async (signal) =>
      (await loadProviderDriver(connection)).createDetached({ ...input, signal }, connection),
    signal: input.signal,
    timeoutMs: Math.min(
      DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS,
      getSandboxProviderContract(connection.provider).deadlines.acquire,
    ),
  });
}

/**
 * Reattach to a sandbox from `createDetachedSandbox`. Close the handle when
 * done. Fails with `SandboxProviderDeadlineError` after
 * `DETACHED_SANDBOX_ATTACH_TIMEOUT_MS`; a late handle is closed, not stopped.
 */
export async function attachDetachedSandbox(
  sandboxId: string,
  connection: SandboxConnection,
): Promise<DetachedSandboxHandle> {
  return runBoundedSandboxProviderOperation({
    onLateSuccess: (sandbox) => sandbox.close(),
    operation: "acquire",
    provider: connection.provider,
    run: async () => (await loadProviderDriver(connection)).attachDetached(sandboxId, connection),
    timeoutMs: DETACHED_SANDBOX_ATTACH_TIMEOUT_MS,
  });
}

/** Acquire a disposable sandbox for trusted Git restoration before sealing replay egress. */
export async function createBenchmarkReplaySandbox(
  input: CreateUtilitySandboxInput,
  connection: SandboxConnection,
): Promise<SandboxHandle> {
  if (connection.provider !== "vercel") {
    throw new Error("Benchmark replay isolation requires Vercel Sandbox.");
  }
  if (process.env.WALLIE_SANDBOX_IMPL === "fake") {
    throw new Error("Hosted benchmark replay is disabled in fake sandbox mode.");
  }
  return acquireUtilitySandbox(input, connection, async (request) =>
    (await import("./vercel")).createVercelBenchmarkReplaySandbox(request, connection),
  );
}

/** Close replay egress before handing the handle to an untrusted operation. */
export async function sealBenchmarkReplaySandbox(sandbox: SandboxHandle, signal: AbortSignal) {
  await (await import("./vercel")).sealVercelBenchmarkReplaySandbox(sandbox, signal);
}

async function acquireUtilitySandbox(
  input: CreateUtilitySandboxInput,
  connection: SandboxConnection,
  create: (input: CreateUtilitySandboxInput) => Promise<SandboxHandle>,
): Promise<SandboxHandle> {
  try {
    return await runBoundedSandboxProviderOperation({
      operation: "acquire",
      provider: connection.provider,
      signal: input.signal,
      timeoutMs: Math.min(
        60_000,
        getSandboxProviderContract(connection.provider).deadlines.acquire,
      ),
      onLateSuccess: (sandbox) => sandbox.stop(),
      run: (signal) => create({ ...input, signal }),
    });
  } catch (error) {
    throw sanitizedSandboxError(error, connection, []);
  }
}

async function loadProviderDriver<Connection extends SandboxConnection>(
  connection: Connection,
): Promise<SandboxProviderDriver<Connection>> {
  return (await loadSandboxProviderDriver(
    connection.provider,
  )) as SandboxProviderDriver<Connection>;
}

export function resolveSandboxImplementation(
  override?: CreateSessionSandboxInput["implementation"],
): SandboxImplementation {
  const impl = override ?? process.env.WALLIE_SANDBOX_IMPL ?? "vercel";
  if (!IMPLEMENTATIONS.includes(impl as SandboxImplementation)) {
    throw new Error(
      `Unknown WALLIE_SANDBOX_IMPL: ${impl}. Expected ${IMPLEMENTATIONS.map((value) => `"${value}"`).join(", ")}.`,
    );
  }
  return impl as SandboxImplementation;
}

function resolveInputImplementation(input: CreateSessionSandboxInput): SandboxImplementation {
  const explicit = input.implementation ?? process.env.WALLIE_SANDBOX_IMPL;
  if (explicit === "fake") return "fake";
  if (input.connection) {
    if (explicit && explicit !== input.connection.provider) {
      throw new Error(
        `Sandbox implementation ${explicit} does not match the ${input.connection.provider} workspace connection.`,
      );
    }
    return input.connection.provider;
  }
  return resolveSandboxImplementation(input.implementation);
}

export async function createSessionSandbox(
  input: CreateSessionSandboxInput,
): Promise<SandboxHandle> {
  const implementation = resolveInputImplementation(input);
  if (implementation === "fake") {
    input.signal?.throwIfAborted();
    const { FakeSandbox } = await import("./fake");
    const sandbox = new FakeSandbox(undefined, {
      baseBranch: input.baseBranch,
      branch: input.branch,
      passthroughExec: true,
    });
    let stopped: Promise<void> | undefined;
    const stop = () => (stopped ??= sandbox.stop());
    const onAbort = () => {
      void stop();
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      input.signal?.throwIfAborted();
      await input.onSandboxCreated?.({ provider: "fake", sandboxId: sandbox.id });
      input.signal?.throwIfAborted();
      if (input.mode?.kind === "checkpoint") {
        const { initializeCheckpointRepository } = await import("./setup");
        const { checkoutSandboxCheckpoint } = await import("./checkout");
        await initializeCheckpointRepository({
          handle: sandbox,
          repoAlreadyCloned: false,
          request: input,
        });
        await checkoutSandboxCheckpoint({
          sandbox,
          branch: input.branch,
          checkpoint: input.mode,
          signal: input.signal,
        });
      }
      input.signal?.throwIfAborted();
      return sandbox;
    } catch (error) {
      await stop();
      throw error;
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  const connection = input.connection;
  if (!connection || connection.provider !== implementation) {
    throw new Error(`Workspace ${implementation} Sandbox connection is required.`);
  }

  try {
    return await runBoundedSandboxProviderOperation({
      onLateSuccess: (handle) => handle.stop(),
      operation: "acquire",
      provider: connection.provider,
      run: async (signal) =>
        (await loadProviderDriver(connection)).create({ ...input, signal }, connection),
      signal: input.signal,
    });
  } catch (error) {
    throw sanitizedSandboxError(error, connection, [input.installationToken]);
  }
}

export async function validateSandboxConnection(connection: SandboxConnection) {
  try {
    const result = await runBoundedSandboxProviderOperation({
      operation: "validate",
      provider: connection.provider,
      run: async () => (await loadProviderDriver(connection)).validate(connection),
    });
    return result.error
      ? { ...result, error: redactSecrets(result.error, connectionSecrets(connection)) }
      : result;
  } catch (error) {
    if (error instanceof SandboxProviderDeadlineError) {
      return { error: error.message, ok: false as const };
    }
    throw error;
  }
}

/** Run one bounded call on an existing resource, giving refused credentials their own error type. */
function runProviderResourceOperation<T>(
  operation: "hasRecoverableSource" | "listRunning" | "stopById",
  connection: SandboxConnection,
  run: (driver: SandboxProviderDriver) => Promise<T>,
): Promise<T> {
  return runBoundedSandboxProviderOperation({
    operation,
    provider: connection.provider,
    run: async () => {
      const driver = await loadProviderDriver(connection);
      try {
        return await run(driver);
      } catch (error) {
        if (!driver.isCredentialRefusal(error)) throw error;
        throw new SandboxCredentialsRefusedError(
          connection.provider,
          redactSandboxProviderError(error, connection),
        );
      }
    },
  });
}

/** Never resume or stop a sandbox while deciding whether recovery still owns it. */
export async function hasRecoverableSandboxSource(
  sandboxId: string,
  connection: SandboxConnection,
): Promise<boolean> {
  try {
    return await runProviderResourceOperation("hasRecoverableSource", connection, (driver) =>
      driver.hasRecoverableSource(sandboxId, connection),
    );
  } catch (error) {
    throw sanitizedSandboxError(error, connection, []);
  }
}

export async function findSandboxAcquisition(
  identity: SandboxAcquisitionIdentity,
  connection: SandboxConnection,
) {
  try {
    return await runProviderResourceOperation("listRunning", connection, (driver) =>
      driver.findAcquisition(identity, connection),
    );
  } catch (error) {
    throw sanitizedSandboxError(error, connection, []);
  }
}

/**
 * Stop one sandbox. Resolves `true` once the provider confirms the stop. A
 * failure throws with `throwOnError`; otherwise it is logged and resolves
 * `false`, so best-effort callers can still tell a stop from a failure.
 */
export async function stopSandboxById(
  sandboxId: string,
  options: {
    connection?: SandboxConnection;
    throwOnError?: boolean;
  } = {},
): Promise<boolean> {
  const connection = options.connection;
  if (!connection) {
    if (resolveSandboxImplementation() === "fake") {
      const { stopFakeSandboxById } = await import("./fake");
      await stopFakeSandboxById(sandboxId);
      return true;
    }
    if (options.throwOnError) throw new Error("Cannot stop sandbox without its connection.");
    console.error("[sandbox] cannot stop sandbox without its connection", { sandboxId });
    return false;
  }

  try {
    await runProviderResourceOperation("stopById", connection, (driver) =>
      driver.stopById(sandboxId, connection),
    );
    return true;
  } catch (error) {
    if (options.throwOnError) throw error;
    console.error("[sandbox] failed to stop sandbox", {
      error: redactSandboxProviderError(error, connection),
      provider: connection.provider,
      sandboxId,
    });
    return false;
  }
}

/**
 * List a connection's active sandboxes. A provider failure always throws
 * (`SandboxCredentialsRefusedError` for a revoked key), so an empty list only
 * ever means nothing is running. Any other error is raw: pass it through `redactSandboxProviderError`
 * before logging or returning it.
 */
export async function listRunningSandboxes(
  options: {
    connection?: SandboxConnection;
    workspaceId?: string;
  } = {},
): Promise<RunningSandboxSummary[]> {
  const connection = options.connection;
  if (!connection) {
    if (resolveSandboxImplementation() === "fake") {
      const { listRunningFakeSandboxes } = await import("./fake");
      return listRunningFakeSandboxes();
    }
    throw new Error("Cannot list sandboxes without a connection.");
  }

  return runProviderResourceOperation("listRunning", connection, (driver) =>
    driver.listRunning(connection, { workspaceId: options.workspaceId }),
  );
}

/**
 * Error text from a provider operation with the connection's credentials
 * removed, safe to log or return. Errors that `listRunningSandboxes` and
 * `stopSandboxById({ throwOnError: true })` throw are raw and must pass
 * through here before surfacing.
 */
export function redactSandboxProviderError(error: unknown, connection: SandboxConnection): string {
  return redactSecrets(
    error instanceof Error ? error.message : String(error),
    connectionSecrets(connection),
  );
}

function connectionSecrets(connection: SandboxConnection): string[] {
  const secretFields = getSandboxProviderContract(connection.provider).credentials.secretFields;
  const credentials = connection.credentials as unknown as Record<string, unknown>;
  return secretFields.flatMap((field) =>
    typeof credentials[field] === "string" ? [credentials[field]] : [],
  );
}

function sanitizedSandboxError(
  error: unknown,
  connection: SandboxConnection,
  extraSecrets: string[] = [],
): Error {
  if (error instanceof SandboxCheckpointRecoveryError) {
    return new SandboxCheckpointRecoveryError(error.code, error.exitCode);
  }
  if (error instanceof SandboxCredentialsRefusedError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const sanitized = new Error(
    redactSecrets(message, [...connectionSecrets(connection), ...extraSecrets]),
  );
  sanitized.name = error instanceof Error ? error.name : "SandboxError";
  return sanitized;
}
