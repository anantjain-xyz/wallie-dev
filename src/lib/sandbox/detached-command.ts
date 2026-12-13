import { randomUUID } from "node:crypto";

import { shellQuote } from "./command";
import type { DetachedSandboxCommand } from "./types";

/**
 * Detached commands for providers without durable command ids (E2B, Daytona).
 * The launcher runs the command under `nohup` with its output and exit status
 * redirected to files, so any later handle on the same sandbox can read them.
 */
// Keep this name so sign-ins started before a deploy can still be read after it.
const FILE_COMMAND_DIR = "/tmp/wallie-codex-auth";
const POLL_INTERVAL_MS = 100;

type ReadSandboxFile = (path: string) => Promise<string | null>;

export class FileBackedDetachedCommand implements DetachedSandboxCommand {
  readonly outputIsSnapshot = true;
  exitCode: number | null = null;
  private readonly exitPath: string;
  private readonly logPath: string;

  constructor(
    readonly id: string,
    private readonly readFile: ReadSandboxFile,
  ) {
    this.exitPath = fileCommandPath(id, "exit");
    this.logPath = fileCommandPath(id, "log");
  }

  async *logs(opts?: { signal?: AbortSignal }): AsyncIterable<{ data: string }> {
    let emitted = 0;
    while (true) {
      const output = await this.output();
      if (output.length > emitted) {
        yield { data: output.slice(emitted) };
        emitted = output.length;
      }
      const exitCode = await this.readExitCode();
      if (exitCode !== null) return;
      await waitForPoll(opts?.signal);
    }
  }

  async output(): Promise<string> {
    return (await this.readFile(this.logPath)) ?? "";
  }

  async wait(opts?: { signal?: AbortSignal }): Promise<DetachedSandboxCommand> {
    while (this.exitCode === null) {
      await this.readExitCode();
      if (this.exitCode === null) await waitForPoll(opts?.signal);
    }
    return this;
  }

  private async readExitCode(): Promise<number | null> {
    const value = (await this.readFile(this.exitPath))?.trim();
    if (!value) return null;
    const exitCode = Number.parseInt(value, 10);
    this.exitCode = Number.isFinite(exitCode) ? exitCode : 1;
    return this.exitCode;
  }
}

/**
 * Build the shell line that starts `cmd args` in the background and returns
 * at once. Run it with the provider's synchronous command API, then track the
 * command with `new FileBackedDetachedCommand(commandId, readFile)`.
 */
export function fileBackedCommandLauncher(input: { args: string[]; cmd: string }): {
  commandId: string;
  script: string;
} {
  const commandId = randomUUID();
  const exitPath = fileCommandPath(commandId, "exit");
  const logPath = fileCommandPath(commandId, "log");
  const command = [input.cmd, ...input.args].map(shellQuote).join(" ");
  const background = `${command}; status=$?; printf '%s' "$status" > ${shellQuote(exitPath)}`;
  return {
    commandId,
    script: [
      `mkdir -p ${shellQuote(FILE_COMMAND_DIR)}`,
      `rm -f ${shellQuote(exitPath)} ${shellQuote(logPath)}`,
      `nohup sh -c ${shellQuote(background)} > ${shellQuote(logPath)} 2>&1 < /dev/null &`,
    ].join("; "),
  };
}

function fileCommandPath(commandId: string, kind: "exit" | "log"): string {
  return `${FILE_COMMAND_DIR}/${commandId}.${kind}`;
}

function waitForPoll(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, POLL_INTERVAL_MS);
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(): Error {
  const error = new Error("The sandbox command log read was aborted.");
  error.name = "AbortError";
  return error;
}
