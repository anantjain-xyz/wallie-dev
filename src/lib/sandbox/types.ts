/**
 * Sandbox abstraction — a per-session Linux microVM used to run the coding
 * agent CLI (Codex or Claude Code). Wraps provider-specific SDKs (Vercel
 * Sandbox, E2B, and Daytona) so the rest of Wallie only depends on this
 * interface.
 */

export interface SandboxExecOptions {
  /** Working directory inside the sandbox. Defaults to the sandbox's repoPath. */
  cwd?: string;
  /** Extra env vars merged on top of the sandbox-wide env. */
  env?: Record<string, string>;
  /** AbortSignal that terminates the command. */
  signal?: AbortSignal;
}

export interface SandboxLogEntry {
  data: string;
  stream: "stdout" | "stderr";
}

/**
 * Handle for a running command inside a sandbox. Mirrors Vercel Sandbox's
 * `Command` shape so the real impl is a thin wrapper. Prefer `output()` for
 * commands that may finish quickly; `logs()` is a forward-only stream and
 * will silently drop output emitted before subscription.
 */
export interface SandboxExecHandle {
  /**
   * Forward-only async iterable of stdout+stderr chunks. NOT line-delimited —
   * callers buffer. This is a live stream, not a replay buffer: short
   * commands can finish before iteration begins, in which case nothing is
   * yielded. Use `output()` for short-lived commands or anywhere subscription
   * timing isn't guaranteed.
   */
  logs(): AsyncIterable<SandboxLogEntry>;
  /**
   * Wait for the command to finish and return its full stdout and stderr.
   * Safe to call regardless of subscription timing — uses the underlying
   * SDK's cached output API.
   */
  output(): Promise<{ stdout: string; stderr: string }>;
  /** Resolves with the process exit code once it finishes. Memoised. */
  exitCode: Promise<number>;
  /** Send a signal to the running process. */
  kill(signal?: "SIGTERM" | "SIGKILL" | "SIGINT"): Promise<void>;
}

export type SandboxCommandResult = { exitCode: number; stdout: string; stderr: string };

/**
 * Per-session sandbox. Owns one git clone, one working branch, and one
 * long-lived filesystem that persists across multiple `exec()` calls (so
 * multi-turn runs don't need to re-clone).
 */
export interface SandboxHandle {
  /** Provider-specific sandbox ID. Used for logs, cancellation, and cleanup. */
  readonly id: string;
  /** Absolute path inside the VM where the repo is checked out. */
  readonly repoPath: string;
  /**
   * Launch a command. Runs detached and streams logs until exit. Callers must
   * either drain `logs()` or ignore them; either way, awaiting `exitCode`
   * resolves once the process finishes.
   */
  exec(cmd: string, args: string[], opts?: SandboxExecOptions): Promise<SandboxExecHandle>;
  /** Execute without opening a live log stream when the provider supports it. */
  execBuffered?(
    cmd: string,
    args: string[],
    opts?: SandboxExecOptions,
  ): Promise<SandboxCommandResult>;
  /** Write a file inside the sandbox. Creates parent dirs as needed. */
  writeFile(path: string, data: string | Buffer, opts?: { mode?: number }): Promise<void>;
  /** Read a file as UTF-8 text. Returns null if missing. */
  readFile(path: string): Promise<string | null>;
  /** Stop and destroy the sandbox. Idempotent; safe to call multiple times. */
  stop(): Promise<void>;
  /** Release local SDK resources when the sandbox has separate remote cleanup. */
  [Symbol.asyncDispose]?(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Factory input
// ---------------------------------------------------------------------------

export type AgentProvider = "codex" | "claude-code" | "cursor" | "opencode" | "pi";
export const SANDBOX_PROVIDER_IDS = ["vercel", "e2b", "daytona"] as const;
export type SandboxProvider = (typeof SANDBOX_PROVIDER_IDS)[number];
export type SandboxImplementation = SandboxProvider | "fake";

export const AGENT_PROVIDER_LABELS = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
} as const satisfies Record<AgentProvider, string>;

export const SANDBOX_PROVIDER_LABELS = {
  vercel: "Vercel Sandbox",
  e2b: "E2B",
  daytona: "Daytona",
} as const satisfies Record<SandboxProvider, string>;

export type VercelSandboxCredentials = {
  projectId: string;
  teamId: string;
  token: string;
};

export type E2BSandboxCredentials = {
  apiKey: string;
  /** Template name or ID in the key's E2B account; the E2B base template when omitted. */
  template?: string;
};

export type DaytonaSandboxCredentials = {
  apiKey: string;
  /** Defaults to Daytona Cloud when omitted. */
  apiUrl?: string;
  target?: string;
};

export type SandboxConnection =
  | {
      credentials: VercelSandboxCredentials;
      provider: "vercel";
      revision: string;
    }
  | {
      credentials: E2BSandboxCredentials;
      provider: "e2b";
      revision: string;
    }
  | {
      credentials: DaytonaSandboxCredentials;
      provider: "daytona";
      revision: string;
    };

export type SandboxCheckoutMode =
  /** Restore a pinned commit; a retained ref, when supplied, must still match. */
  | { kind: "checkpoint"; sha: string; ref?: string }
  /** Clone baseBranch and create a new `branch` from it (default). */
  | { kind: "fresh-branch" }
  /** Clone and check out an existing PR branch (review phase). */
  | { kind: "checkout-pr"; prBranch: string };

/**
 * Summary of a running sandbox returned by `listRunningSandboxes`. The
 * reaper uses these fields to decide whether a sandbox is an orphan worth
 * stopping (id for cross-reference, createdAt for the grace window).
 */
export interface RunningSandboxSummary {
  id: string;
  status: "paused" | "pending" | "running";
  /** Unix epoch milliseconds — provider-native. */
  createdAt: number;
}

export interface CreateSessionSandboxInput {
  /** Workspace owner metadata. New production callers must provide it. */
  workspaceId?: string;
  sessionId: string;
  /** "owner/name" */
  repoFullName: string;
  /** The branch the agent will work on (push target). */
  branch: string;
  /** The branch to start from in fresh-branch mode; ignored for checkpoints. */
  baseBranch: string;
  /** Short-lived GitHub App installation token — passed as clone credentials + push credentials. */
  installationToken: string;
  agentProvider: AgentProvider;
  /**
   * Override the configured sandbox implementation. Capability checks use this
   * to prove Vercel Sandbox works even when local dev uses the fake adapter.
   */
  implementation?: SandboxImplementation;
  mode?: SandboxCheckoutMode;
  /** VM wall-clock timeout. Vercel caps at 45min Hobby / 5h Pro. Default: 30min. */
  timeoutMs?: number;
  /** Optional deadline signal used by bounded route handlers. */
  signal?: AbortSignal;
  /** Required for provider-backed session sandboxes. Omitted only by the fake adapter. */
  connection?: SandboxConnection;
  /** Run/check id used only as provider metadata for ownership and diagnostics. */
  ownerId?: string;
  /** Durable reservation persisted before this provider request starts. */
  acquisition?: SandboxAcquisitionIdentity;
  /**
   * Called immediately after the provider sandbox is created and before setup
   * commands run. Use this to persist Wallie ownership for crash cleanup.
   */
  onSandboxCreated?: (metadata: {
    provider: SandboxImplementation;
    sandboxId: string;
  }) => void | Promise<void>;
}

export type SandboxAcquisitionIdentity = { operationId: string; workspaceId: string };

export interface SandboxProviderDriver<Connection extends SandboxConnection = SandboxConnection> {
  create(input: CreateSessionSandboxInput, connection: Connection): Promise<SandboxHandle>;
  createUtility(input: CreateUtilitySandboxInput, connection: Connection): Promise<SandboxHandle>;
  listRunning(
    connection: Connection,
    options?: { workspaceId?: string },
  ): Promise<RunningSandboxSummary[]>;
  /** Read only: false proves the sandbox no longer retains its source filesystem. */
  hasRecoverableSource(sandboxId: string, connection: Connection): Promise<boolean>;
  findAcquisition(identity: SandboxAcquisitionIdentity, connection: Connection): Promise<string[]>;
  stopById(sandboxId: string, connection: Connection): Promise<void>;
  /** `rejected` means the provider answered and refused the credentials; any other failure may pass. */
  validate(connection: Connection): Promise<{ error?: string; ok: boolean; rejected?: boolean }>;
  /** True when the provider refused the credentials, not when it was unreachable. */
  isCredentialRefusal(error: unknown): boolean;
  /** Boot a short-lived sandbox whose commands outlive the request that started them. */
  createDetached(
    input: CreateDetachedSandboxInput,
    connection: Connection,
  ): Promise<DetachedSandboxHandle>;
  /** Reattach to a sandbox from `createDetached`, for example from a later request. */
  attachDetached(sandboxId: string, connection: Connection): Promise<DetachedSandboxHandle>;
}

export interface CreateUtilitySandboxInput {
  acquisition?: SandboxAcquisitionIdentity;
  workspaceId: string;
  ownerId: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onSandboxCreated: (metadata: { provider: SandboxProvider; sandboxId: string }) => Promise<void>;
}

export interface CreateDetachedSandboxInput {
  /** Sandbox-wide environment, built from the provider's home directory. */
  env(homePath: string): Record<string, string>;
  /** Ownership metadata, recorded where the provider supports it (E2B, Daytona). */
  labels: Record<string, string>;
  /** Sandbox lifetime. The provider destroys the sandbox once it elapses. */
  timeoutMs: number;
  /** Aborts a provider create call that supports cancellation (Vercel, E2B). */
  signal?: AbortSignal;
}

/**
 * A command started in a detached sandbox. A later request can look it up by
 * id and read its progress while it runs.
 */
export interface DetachedSandboxCommand {
  readonly id: string;
  /** Null while the command runs. */
  readonly exitCode: number | null;
  /**
   * True when every `logs()` call replays all output from the start, so a
   * caller replaces its saved output rather than appending to it.
   */
  readonly outputIsSnapshot: boolean;
  /** Combined stdout and stderr until the command exits or `signal` aborts. */
  logs(opts?: { signal?: AbortSignal }): AsyncIterable<{ data: string }>;
  /** Combined stdout and stderr so far. */
  output(): Promise<string>;
  /** Resolve with the finished command; rejects when `signal` aborts first. */
  wait(opts?: { signal?: AbortSignal }): Promise<DetachedSandboxCommand>;
}

/**
 * A sandbox for one short-lived detached command, such as Codex device sign-in.
 * It has no repository checkout; the handle can be rebuilt from its id with
 * `attachDetached`, so each request releases its handle with `close()`.
 */
export interface DetachedSandboxHandle {
  /** Provider-specific sandbox ID. Used to reattach, stop and clean up. */
  readonly id: string;
  /** The sandbox user's home directory, used as the working directory. */
  readonly homePath: string;
  /** Start a command in the background and return once it has launched. */
  startCommand(input: {
    args: string[];
    cmd: string;
    cwd: string;
    env: Record<string, string>;
  }): Promise<DetachedSandboxCommand>;
  /** Look up a command that `startCommand` launched, possibly from another handle. */
  getCommand(commandId: string): Promise<DetachedSandboxCommand>;
  /** Read a file as UTF-8 text. Returns null if missing. */
  readFile(path: string): Promise<string | null>;
  /** Stop and destroy the sandbox. */
  stop(): Promise<void>;
  /** Release local SDK resources and leave the remote sandbox running. */
  close(): Promise<void>;
}
