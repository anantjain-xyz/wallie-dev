import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { shellQuote } from "@/lib/sandbox/command";
import type { SandboxExecOptions, SandboxHandle } from "@/lib/sandbox/types";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import { isRunEnvironmentName } from "@/lib/secrets/run-environment-policy";
import type { Database } from "@/lib/supabase/database.types";

/** Matches the source checkpoint scan, which ignores shorter values. */
export const MIN_SENSITIVE_RUN_VALUE_LENGTH = 8;

/**
 * Workspace secrets passed to one attempt as environment variables.
 *
 * Values are decrypted in the worker directly before the agent starts and are
 * delivered only through private files outside the checkout. They never enter
 * a command line, prompt, log, artifact or database row; callers must add
 * `values` to every redaction and checkpoint sensitive-value list.
 */
export type RunEnvironment = {
  /** Names passed to the run, sorted. */
  readonly names: readonly string[];
  /** Names withheld because the run-environment policy reserves them, sorted. */
  readonly reserved: readonly string[];
  /**
   * Values long enough to treat as secret, for redaction and the checkpoint
   * scan only. Shorter values (ports, flags) are configuration: redacting
   * "3000" or "true" everywhere would corrupt run output.
   */
  readonly values: readonly string[];
  readonly entries: ReadonlyArray<readonly [name: string, value: string]>;
};

export class RunEnvironmentUnavailableError extends Error {
  constructor() {
    super("Wallie could not load the workspace secrets for this run.");
    this.name = "RunEnvironmentUnavailableError";
  }
}

export async function loadWorkspaceRunEnvironment(input: {
  admin: SupabaseClient<Database>;
  workspaceId: string;
  signal?: AbortSignal;
}): Promise<RunEnvironment> {
  input.signal?.throwIfAborted();
  const query = input.admin
    .from("workspace_secrets")
    .select("key, encrypted_value")
    .eq("workspace_id", input.workspaceId);
  const { data, error } = await (input.signal ? query.abortSignal(input.signal) : query);
  input.signal?.throwIfAborted();
  if (error || !data) throw new RunEnvironmentUnavailableError();
  const entries: Array<readonly [string, string]> = [];
  const reserved: string[] = [];
  for (const row of data) {
    if (!isRunEnvironmentName(row.key)) {
      reserved.push(row.key);
      continue;
    }
    let value: string;
    try {
      value = decryptSecretValue(row.encrypted_value);
    } catch {
      // intentional: the decryption error is replaced by a fixed message so no
      // later change can leak payload material through it.
      throw new RunEnvironmentUnavailableError();
    }
    entries.push([row.key, value]);
  }
  entries.sort(([left], [right]) => left.localeCompare(right));
  return {
    entries,
    names: entries.map(([name]) => name),
    reserved: reserved.sort(),
    values: entries
      .map(([, value]) => value)
      .filter((value) => value.length >= MIN_SENSITIVE_RUN_VALUE_LENGTH),
  };
}

/**
 * Each assignment applies only when the variable is still unset, so a value
 * that Wallie or the sandbox already set for a command always wins, even for a
 * name the policy did not anticipate.
 */
export function renderRunEnvironmentFile(environment: RunEnvironment): string {
  return environment.entries
    .map(([name, value]) => {
      if (!isRunEnvironmentName(name)) throw new RunEnvironmentUnavailableError();
      return `if [ -z "\${${name}+x}" ]; then export ${name}=${shellQuote(value)}; fi`;
    })
    .join("\n")
    .concat("\n");
}

/**
 * Sources the private environment file named by `$1`, then replaces itself
 * with the requested command. Tracing is forced off before the file is read.
 * A missing file is skipped so cleanup commands still run after removal.
 */
export const RUN_ENVIRONMENT_LOADER = [
  "set +x +v",
  'if [ -f "$1" ]; then . "$1" || exit 126; fi',
  "shift",
  'exec "$@"',
].join("\n");

const cleanupTimeoutMs = 5_000;

/**
 * Private environment files staged in one sandbox. Each stage writes a fresh
 * file at a new random path, so a later phase (validation) never reads a file
 * the agent could have rewritten.
 */
export class StagedRunEnvironment {
  private readonly directories = new Set<string>();

  constructor(
    private readonly sandbox: SandboxHandle,
    readonly environment: RunEnvironment,
  ) {}

  get empty(): boolean {
    return this.environment.entries.length === 0;
  }

  /** Write a fresh owner-only environment file and return its path. */
  async stage(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const directory = `/tmp/wallie-run-env-${randomUUID()}`;
    // Register first: a provider can fail after creating the directory.
    this.directories.add(directory);
    try {
      const created = await this.sandbox.exec("mkdir", ["-m", "700", "--", directory], {
        cwd: "/tmp",
        signal,
      });
      if ((await created.exitCode) !== 0) throw new RunEnvironmentUnavailableError();
      const path = `${directory}/env`;
      await this.sandbox.writeFile(path, renderRunEnvironmentFile(this.environment), {
        mode: 0o600,
      });
      return path;
    } catch (error) {
      signal?.throwIfAborted();
      // Provider write errors may echo the payload; never keep them as a cause.
      if (error instanceof RunEnvironmentUnavailableError) throw error;
      throw new RunEnvironmentUnavailableError();
    }
  }

  /** Remove every staged file. Best effort and bounded; it never throws. */
  async cleanup(): Promise<boolean> {
    if (!this.directories.size) return true;
    const directories = [...this.directories];
    try {
      const removal = await this.sandbox.exec("rm", ["-rf", "--", ...directories], {
        cwd: "/tmp",
        signal: AbortSignal.timeout(cleanupTimeoutMs),
      });
      const removed = (await removal.exitCode) === 0;
      if (removed) this.directories.clear();
      return removed;
    } catch {
      // intentional: cleanup is best effort; the caller treats false as "not removed".
      return false;
    }
  }
}

function wrap(path: string, cmd: string, args: string[]): [string, string[]] {
  return [
    "bash",
    ["--noprofile", "--norc", "-c", RUN_ENVIRONMENT_LOADER, "wallie-run-env", path, cmd, ...args],
  ];
}

/**
 * A sandbox handle whose commands start with the staged environment loaded.
 * Only the environment file path travels with a command, never a value.
 * Hand it to the agent runner only: checkpoint, validation identity and
 * publication steps keep using the plain handle.
 */
export function withRunEnvironment(sandbox: SandboxHandle, path: string): SandboxHandle {
  const handle: SandboxHandle = {
    get id() {
      return sandbox.id;
    },
    get repoPath() {
      return sandbox.repoPath;
    },
    exec: (cmd: string, args: string[], opts?: SandboxExecOptions) =>
      sandbox.exec(...wrap(path, cmd, args), opts),
    writeFile: (target, data, opts) => sandbox.writeFile(target, data, opts),
    readFile: (target) => sandbox.readFile(target),
    stop: () => sandbox.stop(),
  };
  if (sandbox.execBuffered) {
    const execBuffered = sandbox.execBuffered.bind(sandbox);
    handle.execBuffered = (cmd, args, opts) => execBuffered(...wrap(path, cmd, args), opts);
  }
  return handle;
}
