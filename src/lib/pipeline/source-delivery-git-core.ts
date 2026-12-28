import "server-only";

import { createHash } from "node:crypto";

import { isWallieCheckpointRef } from "@/lib/checkpoint-ref";
import { MAX_SOURCE_CHECKPOINT_BYTES, SOURCE_CHECKPOINT_REF } from "./source-checkpoint";

const SHA = /^[a-f0-9]{40}$/;
export type GitExecutor = (
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    maxBuffer: number;
    timeout: number;
  },
) => Promise<{ stdout: string; stderr: string }>;

/** A failure this module detected itself: its message is fixed text and safe to keep. */
class SourceRestoreError extends Error {}

/** Restore objects into a bare repository. Recovery never executes source code. */
export async function restoreAndPushSourceWithWorkspace(
  input: {
    baseSha: string;
    headSha: string;
    bytes: Buffer;
    sha256: string;
    /** Constructed by the caller from the validated GitHub repository identity. */
    remoteUrl: string;
    token: string;
    signal?: AbortSignal;
    beforePush?: () => Promise<void>;
    retainedRef: string;
    runId: string;
  },
  dependencies: { execGit: GitExecutor; createWorkspace: () => Promise<SourceGitWorkspace> },
): Promise<string> {
  if (
    !SHA.test(input.baseSha) ||
    !SHA.test(input.headSha) ||
    input.bytes.length > MAX_SOURCE_CHECKPOINT_BYTES ||
    createHash("sha256").update(input.bytes).digest("hex") !== input.sha256
  ) {
    throw new Error("Source checkpoint integrity verification failed.");
  }
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(input.remoteUrl)) {
    throw new Error("Source delivery requires a canonical GitHub repository URL.");
  }
  const ref = input.retainedRef;
  if (!isWallieCheckpointRef(ref, input.headSha, input.runId)) {
    throw new Error("Exact checkpoint publication requires a retained checkpoint ref.");
  }
  const signal = AbortSignal.any([
    AbortSignal.timeout(60_000),
    ...(input.signal ? [input.signal] : []),
  ]);
  signal.throwIfAborted();
  const headerEnd = input.bytes.indexOf("\n\n");
  if (headerEnd < 0 || headerEnd > 65536) throw new Error("Invalid source bundle header.");
  const prerequisites = [
    ...new Set(
      input.bytes
        .subarray(0, headerEnd)
        .toString("utf8")
        .split("\n")
        .map((line) => /^-([a-f0-9]{40}) /.exec(line)?.[1])
        .filter((sha): sha is string => !!sha),
    ),
  ];
  const workspace = await dependencies.createWorkspace();
  const root = workspace.path;
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    LANG: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${input.token}`).toString("base64")}`,
  };
  const execGit = dependencies.execGit;
  const git = async (args: string[]) => {
    signal.throwIfAborted();
    const result = await execGit(args, {
      cwd: root,
      env,
      signal,
      maxBuffer: 1024 * 1024,
      timeout: 30_000,
    });
    signal.throwIfAborted();
    return result;
  };
  const remoteHead = async () => {
    const { stdout } = await git(["ls-remote", "--refs", input.remoteUrl, ref]);
    const sha = stdout
      .trim()
      .split("\n")
      .map((line) => line.split(/\s+/))
      .find(([, name]) => name === ref)?.[0];
    if (sha && !SHA.test(sha)) throw new SourceRestoreError("Invalid remote source commit.");
    return sha;
  };
  try {
    await git(["check-ref-format", ref]);
    await git(["init", "--bare", "--quiet"]);
    await workspace.writeBundle(input.bytes);
    // Merge history can exclude multiple ancestors. Fetch every declared
    // prerequisite rather than assuming a depth-one base provides them all.
    if (prerequisites.length)
      await git(["fetch", "--no-tags", "--depth=1", input.remoteUrl, ...prerequisites]);
    await git(["bundle", "verify", "source.bundle"]);
    const unbundled = await git(["bundle", "unbundle", "source.bundle"]);
    const refs = unbundled.stdout.trim().split("\n");
    if (!refs.includes(`${input.headSha} ${SOURCE_CHECKPOINT_REF}`)) {
      throw new SourceRestoreError("Checkpoint does not contain its recorded source commit.");
    }
    const existing = await remoteHead();
    if (existing === input.headSha) return ref;
    if (existing)
      throw new SourceRestoreError("Retained checkpoint ref has a different source commit.");
    await input.beforePush?.();
    signal.throwIfAborted();
    try {
      // An empty expected lease only creates an absent ref. Even an ancestor
      // written after our read must remain untouched by this publication.
      await git(["push", `--force-with-lease=${ref}:`, input.remoteUrl, `${input.headSha}:${ref}`]);
    } catch {
      signal.throwIfAborted();
      // A transport failure can happen after the server accepted the push.
      // Only an exact remote read below can establish publication proof.
    }
    if ((await remoteHead()) !== input.headSha) {
      throw new SourceRestoreError("Retained checkpoint ref could not be verified.");
    }
    return ref;
  } catch (error) {
    if (error instanceof SourceRestoreError) throw error;
    // Git transport errors can repeat authorization headers or credential URLs.
    // Keep both raw tokens and base64 basic-auth values out of durable errors.
    // eslint-disable-next-line preserve-caught-error -- The cause can hold those values.
    throw new Error("Could not restore and push the source checkpoint.");
  } finally {
    await workspace.close();
  }
}

export type SourceRestoreInput = Parameters<typeof restoreAndPushSourceWithWorkspace>[0];
export interface SourceGitWorkspace {
  path: string;
  writeBundle(bytes: Buffer): Promise<void>;
  close(): Promise<void>;
}
