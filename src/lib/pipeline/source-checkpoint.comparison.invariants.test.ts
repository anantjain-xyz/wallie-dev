import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecOptions } from "@/lib/sandbox/types";

import { captureSourceCheckpoint } from "./source-checkpoint";

let sandbox: FakeSandbox | undefined;
afterEach(async () => {
  await sandbox?.stop();
  sandbox = undefined;
});

describe("source checkpoint of a changed checkout", () => {
  // Fix: e9e5312d (#182)
  it("is never reported as unchanged, whichever git command fails and on whichever call", async () => {
    sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    const repository = sandbox;
    const path = (name: string) => join(repository.repoPath, name);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository.repoPath, encoding: "utf8" }).trim();
    const realGit = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const base = git("rev-parse", "HEAD");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.com");

    const changes = {
      "new file": () => writeFileSync(path("source.ts"), "source"),
      staged: () => {
        writeFileSync(path("source.ts"), "source");
        git("add", "source.ts");
      },
      committed: () => {
        writeFileSync(path("source.ts"), "source");
        git("add", "source.ts");
        git("commit", "-qm", "Agent work");
      },
    };

    /** Captures a changed checkout while the numbered call of one git command fails. */
    async function capture(change: keyof typeof changes, command = "none", call = 0) {
      git("reset", "-q", "--hard", base);
      git("clean", "-ffdxq");
      changes[change]();
      const shim = path(".git/failing");
      rmSync(shim, { force: true, recursive: true });
      mkdirSync(shim);
      const log = join(shim, "calls");
      // The log names every command that ran, and ends a failed one with an exclamation mark.
      writeFileSync(
        join(shim, "git"),
        `#!/bin/bash
name=; skip=
for arg; do
  if [ -n "$skip" ]; then skip=; continue; fi
  case "$arg" in -c) skip=1 ;; -*) ;; *) name=$arg; break ;; esac
done
echo "$name" >> ${log}
if [ "$name" = ${command} ] && [ "$(grep -cx "$name" ${log})" -eq ${call} ]; then
  echo "$name!" >> ${log}
  exit 128
fi
exec ${realGit} "$@"
`,
        { mode: 0o755 },
      );
      const failing = Object.assign(Object.create(repository) as FakeSandbox, {
        exec: (cmd: string, args: string[], options: SandboxExecOptions = {}) =>
          repository.exec(cmd, args, {
            ...options,
            env: { ...options.env, PATH: `${shim}:${process.env.PATH}` },
          }),
      });
      const result = await captureSourceCheckpoint({ sandbox: failing, baseSha: base }).then(
        ({ kind }) => kind,
        () => "failed",
      );
      return { result, ran: readFileSync(log, "utf8").trim().split("\n") };
    }

    const kinds = Object.keys(changes) as (keyof typeof changes)[];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...kinds), fc.nat(1_000), async (change, pick) => {
        const { ran, result: normally } = await capture(change);
        expect(normally).toBe("bundle");
        const calls = ran.map((command, index) => ({
          command,
          call: ran.slice(0, index + 1).filter((name) => name === command).length,
        }));
        const later = calls.filter(({ call }) => call > 1);
        // The first call of every command the capture ran, and any one of the later calls.
        for (const { command, call } of [
          ...calls.filter((one) => one.call === 1),
          later[pick % later.length]!,
        ]) {
          const { ran: tried, result } = await capture(change, command, call);
          const label = `${change}, ${command} call ${call}`;
          expect(["bundle", "failed"], label).toContain(result);
          if (call === 1) expect(tried, label).toContain(`${command}!`);
        }
      }),
      // Each run is over ten captures of a real repository; every one can catch the bug.
      { numRuns: 1, endOnFailure: true },
    );
  }, 60_000);
});
