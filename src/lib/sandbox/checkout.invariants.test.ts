import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandExitError, Sandbox } from "e2b";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createSessionSandbox } from "./index";

vi.mock("e2b", async (importOriginal) => ({
  ...(await importOriginal<typeof import("e2b")>()),
  Sandbox: { create: vi.fn() },
}));

const sha = "a".repeat(40);
const ref = "refs/heads/wallie/checkpoints/accepted";
const branch = "wallie/session";

/** What Git does in the sandbox: every subcommand succeeds on a clean checkout unless told otherwise. */
type Git = {
  /** Exit code of a failing subcommand, after it printed `output`. */
  fails: Partial<Record<string, { code: number; output: string }>>;
  head?: string;
  status?: string;
  /** Exit code of the checkout's shell when the script never gets to run. */
  shell?: number;
};
let git: Git;
let commands: string[];
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "wallie-checkout-invariants-"));
});
afterAll(() => rmSync(home, { force: true, recursive: true }));

/** Runs a setup command in a real shell whose `git` follows `git` above. */
function runInSandbox(command: string) {
  const isCheckout = command.includes("check-ref-format");
  if (command.includes("npm install -g") || (git.shell !== undefined && !isCheckout)) {
    return { exitCode: 0, stderr: "", stdout: "" };
  }
  if (git.shell !== undefined) return { exitCode: git.shell, stderr: "", stdout: "" };
  const stub = `git() {
    while [ "$1" = -c ] || [ "$1" = -C ]; do shift 2; done
    printf '%s\\n' "$1" >&3
    case "$1" in
${Object.entries(git.fails)
  .map(([name, failure]) => `${name}) printf %s "$OUTPUT"; return ${failure!.code};;`)
  .join("\n")}
    esac
    case "$1" in
      cat-file) return 1;;
      rev-parse) printf '%s\\n' "$HEAD_SHA";;
      status) printf %s "$STATUS";;
      symbolic-ref) printf '%s\\n' ${branch};;
    esac
  }
  export -f git
  ${command.replaceAll("/home/user/wallie/repo", `${home}/repo`)}`;
  const shell = spawnSync("bash", ["-c", stub], {
    cwd: home,
    encoding: "utf8",
    env: {
      GH_TOKEN: "token",
      HEAD_SHA: git.head ?? sha,
      HOME: home,
      NODE_ENV: "test",
      OUTPUT: Object.values(git.fails)[0]?.output ?? "",
      PATH: process.env.PATH,
      STATUS: git.status ?? "",
    },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  commands.push(...shell.output[3]!.split("\n").filter(Boolean));
  return { exitCode: shell.status ?? 1, stderr: shell.stderr, stdout: shell.stdout };
}

beforeEach(() => {
  vi.mocked(Sandbox.create).mockResolvedValue({
    commands: {
      run: async (command: string) => {
        const result = runInSandbox(command);
        return {
          kill: async () => true,
          wait: async () => {
            if (result.exitCode !== 0) throw new CommandExitError(result);
            return result;
          },
        };
      },
    },
    kill: async () => true,
    sandboxId: "sandbox",
  } as unknown as Sandbox);
});

/** Restores the checkpoint as a retry does; resolves with the refusal, if any. */
async function restore(state: Git, withRef: boolean) {
  git = state;
  commands = [];
  return createSessionSandbox({
    agentProvider: "codex",
    baseBranch: "main",
    branch,
    connection: { credentials: { apiKey: "e2b-key" }, provider: "e2b", revision: "1" },
    installationToken: "installation-token",
    mode: { kind: "checkpoint", sha, ...(withRef ? { ref } : {}) },
    repoFullName: "acme/app",
    sessionId: "session",
  }).then(
    () => "restored",
    (error: unknown) => error,
  );
}

describe("restoring a checkpoint", () => {
  // Fix: 79906d2b (#605)
  it("goes on to the checkout only if git status succeeded and listed nothing, whatever a failing one printed", async () => {
    const listing = fc.oneof(
      { arbitrary: fc.constant(""), weight: 3 },
      { arbitrary: fc.constantFrom("?? new.txt\n", " M app.ts\n", "fatal: bad index"), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.oneof(fc.constant(128), fc.integer({ min: 1, max: 255 })), { freq: 3 }),
        listing,
        fc.boolean(),
        async (failure, output, withRef) => {
          const result = await restore(
            failure === null
              ? { fails: {}, status: output }
              : { fails: { status: { code: failure, output } } },
            withRef,
          );
          const clean = failure === null && output === "";
          expect(commands.includes("checkout")).toBe(clean);
          if (clean) expect(result).toBe("restored");
          else {
            expect(result).toMatchObject({
              code: failure === null ? "dirty_checkout" : "checkpoint_command_failed",
            });
          }
        },
      ),
      { examples: [[128, "", false]], numRuns: 40 },
    );
  });

  // Fix: 79906d2b (#605)
  it("names the step that failed (repository setup, status, fetch, checkout) and keeps the command's exit code", async () => {
    const steps = {
      checkout: { code: "checkout_failed", exitCode: 74 },
      config: { code: "repository_setup_failed", exitCode: undefined },
      fetch: { code: "checkpoint_unavailable", exitCode: 71 },
      init: { code: "repository_setup_failed", exitCode: undefined },
      remote: { code: "repository_setup_failed", exitCode: undefined },
      status: { code: "checkpoint_command_failed", exitCode: 75 },
    };
    for (const [step, expected] of Object.entries(steps)) {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 255 }),
          fc.boolean(),
          async (failure, withRef) => {
            const result = await restore(
              { fails: { [step]: { code: failure, output: "" } } },
              withRef,
            );
            // Repository setup ends with Git's own code; the checkout gives each step one.
            const exitCode = expected.exitCode ?? failure;
            expect(result, step).toMatchObject({ code: expected.code, exitCode });
            expect(String(result)).toContain(`(exit ${exitCode})`);
          },
        ),
        { numRuns: 5 },
      );
    }
  });

  // Fix: 79906d2b (#605)
  it("reports every exit code its script does not assign, such as a killed shell's, as a failed command with that code", async () => {
    const assigned = [70, 71, 72, 73, 74];
    for (let shell = 1; shell < 256; shell += 1) {
      if (assigned.includes(shell)) continue;
      expect(await restore({ fails: {}, shell }, true)).toMatchObject({
        code: "checkpoint_command_failed",
        exitCode: shell,
      });
    }
  });

  it("reports the same refusal whatever the logout file of the sandbox image does", async () => {
    const refusals: Array<{ state: Git; code: string; exitCode: number }> = [
      { state: { fails: {}, status: " M app.ts\n" }, code: "dirty_checkout", exitCode: 73 },
      { state: { fails: {}, head: "b".repeat(40) }, code: "sha_mismatch", exitCode: 72 },
      {
        state: { fails: { fetch: { code: 128, output: "" } } },
        code: "checkpoint_unavailable",
        exitCode: 71,
      },
      {
        state: { fails: { checkout: { code: 128, output: "" } } },
        code: "checkout_failed",
        exitCode: 74,
      },
    ];
    const logout = join(home, ".bash_logout");
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...refusals),
          // Debian's file ends in a command that fails without a terminal.
          fc.constantFrom("false\n", "exit 0\n", "exit 9\n"),
          async ({ state, ...refusal }, file) => {
            writeFileSync(logout, file);
            expect(await restore(state, true)).toMatchObject(refusal);
          },
        ),
        { numRuns: 12 },
      );
    } finally {
      rmSync(logout, { force: true });
    }
  });
});
