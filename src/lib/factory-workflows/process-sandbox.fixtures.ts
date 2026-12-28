import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

import type { SandboxHandle } from "@/lib/sandbox/types";

export function sandboxWithExec(repoPath: string, exec: SandboxHandle["exec"]): SandboxHandle {
  return {
    id: repoPath,
    repoPath,
    exec,
    async readFile(path) {
      return readFile(path, "utf8").catch(() => null);
    },
    async writeFile(path, data, options) {
      await writeFile(path, data, options);
    },
    async stop() {},
  };
}

/** Runs each command as a local process that sees only `env` and the caller's own variables. */
export function processSandbox(repoPath: string, env: Record<string, string | undefined>) {
  return sandboxWithExec(repoPath, async (command, args, options) => {
    const child = execFile(command, args, {
      cwd: options?.cwd ?? repoPath,
      env: {
        NODE_ENV: "test",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        ...env,
        ...options?.env,
      },
      signal: options?.signal,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    // The signal may kill the process before it exits normally.
    child.on("error", () => undefined);
    const exitCode = new Promise<number>((resolve) => {
      child.once("close", (code) => resolve(code ?? -1));
    });
    return {
      exitCode,
      async output() {
        await exitCode;
        return { stdout, stderr };
      },
      async *logs() {
        yield* [];
      },
      async kill(signal) {
        child.kill(signal);
      },
    };
  });
}
