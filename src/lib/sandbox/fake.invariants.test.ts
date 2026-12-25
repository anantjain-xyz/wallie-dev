import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { FakeSandbox } from "./fake";
import { createSessionSandbox } from "./index";

/** The local sandbox as session runs get it. */
const createLocalSandbox = () =>
  createSessionSandbox({
    agentProvider: "codex",
    baseBranch: "main",
    branch: "wallie/local",
    implementation: "fake",
    installationToken: "token",
    repoFullName: "acme/app",
    sessionId: "session",
  }) as Promise<FakeSandbox>;

describe("a command the local fake sandbox has no script for", () => {
  // Fix: 04a0d1c4 (#126)
  it("ends with the exit code, stdout and stderr of the same process run directly, for short output", async () => {
    const sandbox = await createLocalSandbox();
    const text = fc.string({ maxLength: 12, unit: "grapheme" });
    // A shell reports a process ended by signal n as 128 + n.
    const signalCodes: Partial<Record<NodeJS.Signals, number>> = {
      SIGHUP: 129,
      SIGKILL: 137,
      SIGTERM: 143,
    };
    const command = fc.oneof(
      fc.record({ code: fc.nat({ max: 255 }), err: text, out: text }).map(({ code, err, out }) => ({
        args: ["-c", 'printf %s "$1"; printf %s "$2" >&2; exit "$3"', "sh", out, err, `${code}`],
        cmd: "bash",
      })),
      text.map((out) => ({ args: ["%s", out], cmd: "printf" })),
      fc.constantFrom<{ args: string[]; cmd: string }>(
        { args: [], cmd: "true" },
        { args: [], cmd: "false" },
        { args: ["branch", "--show-current"], cmd: "git" },
        { args: ["cat-file", "-e", "missing"], cmd: "git" },
        { args: ["-c", "kill -HUP $$"], cmd: "bash" },
        { args: ["-c", "kill -KILL $$"], cmd: "bash" },
        { args: ["-c", "kill -TERM $$"], cmd: "bash" },
      ),
    );
    try {
      await fc.assert(
        fc.asyncProperty(command, async ({ args, cmd }) => {
          const process = await sandbox.exec(cmd, args);
          // Only a fake that runs commands has a checkout on disk.
          const cwd = existsSync(sandbox.repoPath) ? sandbox.repoPath : tmpdir();
          const direct = spawnSync(cmd, args, { cwd, encoding: "utf8" });
          expect({ ...(await process.output()), exitCode: await process.exitCode }).toEqual({
            exitCode: direct.signal ? signalCodes[direct.signal] : direct.status,
            stderr: direct.stderr,
            stdout: direct.stdout,
          });
        }),
        { numRuns: 60 },
      );
    } finally {
      await sandbox.stop();
    }
  });

  // Fix: ab8c5f8e (#572)
  it("gets a home directory that only its sandbox uses, outside the checkout, and that stop deletes", async () => {
    const directories = fc.constantFrom("default", "checkout", "subdirectory", "shared temp");
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(directories, { minLength: 1, maxLength: 3 }), {
          minLength: 2,
          maxLength: 3,
        }),
        async (sandboxes) => {
          const homes: string[] = [];
          for (const commands of sandboxes) {
            const sandbox = await createLocalSandbox();
            const seen = new Set<string>();
            for (const directory of commands) {
              const cwd = {
                checkout: sandbox.repoPath,
                default: undefined,
                "shared temp": "/tmp",
                subdirectory: join(sandbox.repoPath, ".git"),
              }[directory];
              const process = await sandbox.exec(
                "bash",
                [
                  "-c",
                  'git config --global credential.helper store && touch "$HOME/.git-credentials" && printf %s "$HOME"',
                ],
                { cwd },
              );
              expect(await process.exitCode).toBe(0);
              seen.add(realpathSync((await process.output()).stdout));
            }
            const checkout = realpathSync(sandbox.repoPath);
            const status = spawnSync("git", ["status", "--porcelain"], {
              cwd: checkout,
              encoding: "utf8",
            });
            await sandbox.stop();
            expect(status.stdout).toBe("");
            expect(seen.size).toBe(1);
            const [home] = [...seen];
            expect(relative(checkout, home), home).toMatch(/^\.\.\//);
            expect(existsSync(home)).toBe(false);
            homes.push(home);
          }
          expect(new Set(homes).size).toBe(homes.length);
        },
      ),
      { numRuns: 12 },
    );
  });
});
