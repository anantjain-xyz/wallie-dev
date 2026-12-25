import type {
  SandboxCommandResult,
  SandboxExecOptions,
  SandboxHandle,
  SandboxLogEntry,
} from "./types";

export async function runBufferedSandboxCommand(
  sandbox: Pick<SandboxHandle, "exec" | "execBuffered">,
  cmd: string,
  args: string[],
  opts: SandboxExecOptions,
): Promise<SandboxCommandResult> {
  if (sandbox.execBuffered) return sandbox.execBuffered(cmd, args, opts);
  const process = await sandbox.exec(cmd, args, opts);
  const [output, exitCode] = await Promise.all([process.output(), process.exitCode]);
  return { ...output, exitCode };
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function shellJoin(command: string, args: string[]): string {
  return [command, ...args].map(shellQuote).join(" ");
}

export function shellEnvPrefix(env: Record<string, string> | undefined): string {
  if (!env || Object.keys(env).length === 0) return "";

  const assignments = Object.entries(env).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid sandbox environment variable name: ${key}`);
    }
    return `${key}=${shellQuote(value)}`;
  });
  return `env ${assignments.join(" ")} `;
}

export function redactSecrets(message: string, secrets: Array<string | undefined>): string {
  const variants = secrets
    .filter((secret): secret is string => Boolean(secret && secret.length >= 4))
    .flatMap((secret) => [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]);
  // Longest first prevents overlapping credentials from leaving the suffix of
  // a longer secret visible after a shorter prefix has already been replaced.
  return [...new Set(variants)]
    .sort((left, right) => right.length - left.length)
    .reduce((redacted, secret) => redacted.replaceAll(secret, "[REDACTED]"), message);
}

/** Small replaying async queue used to bridge callback-based provider logs. */
export class SandboxLogBuffer {
  private readonly entries: SandboxLogEntry[] = [];
  private closed = false;
  private failure: Error | undefined;
  private readonly waiters = new Set<() => void>();

  push(entry: SandboxLogEntry): void {
    if (this.closed) return;
    this.entries.push(entry);
    this.wake();
  }

  /** Appends the part of the provider's final output that never reached the live stream. */
  complete(output: { stderr: string; stdout: string }): void {
    for (const stream of ["stdout", "stderr"] as const) {
      const sent = this.entries
        .filter((entry) => entry.stream === stream)
        .map((entry) => entry.data)
        .join("");
      // A stream that closes inside a multi-byte character ends in replacement characters.
      const received = [sent, sent.replace(/\uFFFD+$/, "")].find((prefix) =>
        output[stream].startsWith(prefix),
      );
      const missed = received === undefined ? "" : output[stream].slice(received.length);
      if (missed) this.push({ data: missed, stream });
    }
  }

  /** Ends the stream. With a failure, readers get it after the last entry. */
  close(failure?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.failure = failure;
    this.wake();
  }

  stream(): AsyncIterable<SandboxLogEntry> {
    const entries = this.entries;
    const isClosed = () => this.closed;
    const failed = () => this.failure;
    const waiters = this.waiters;
    return {
      async *[Symbol.asyncIterator]() {
        let index = 0;
        while (true) {
          while (index < entries.length) {
            yield entries[index++]!;
          }
          const failure = failed();
          if (failure) throw failure;
          if (isClosed()) return;
          await new Promise<void>((resolve) => waiters.add(resolve));
        }
      },
    };
  }

  private wake(): void {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
}
