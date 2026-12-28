import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";

/**
 * Runs the generated shell commands for real, with the machine-wide managed
 * paths redirected under `machineRoot` and the caller choosing the inherited environment.
 */
export class LocalShellSandbox extends FakeSandbox {
  constructor(
    private readonly checkout: string,
    private readonly machineRoot: string,
    private readonly inherited: NodeJS.ProcessEnv,
  ) {
    super();
  }

  override async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    this.calls.push({ cmd, args, opts });
    const result = spawnSync(
      cmd,
      args.map((arg) =>
        arg
          .replaceAll("/etc/opencode", `${this.machineRoot}/etc/opencode`)
          .replaceAll("/Library/", `${this.machineRoot}/Library/`),
      ),
      {
        cwd: opts.cwd === "/tmp" ? "/tmp" : this.checkout,
        encoding: "utf8",
        env: { ...this.inherited, ...opts.env },
      },
    );
    return {
      logs: async function* () {
        yield { stream: "stdout" as const, data: result.stdout };
        yield { stream: "stderr" as const, data: result.stderr };
      },
      output: async () => ({ stdout: result.stdout, stderr: result.stderr }),
      exitCode: Promise.resolve(result.status ?? 1),
      kill: async () => undefined,
    };
  }

  override async writeFile(path: string, data: string | Buffer, opts: { mode?: number } = {}) {
    await super.writeFile(path, data, opts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { mode: opts.mode });
  }
}
