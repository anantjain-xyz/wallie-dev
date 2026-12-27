import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { withoutRepositoryGitEnv } from "./git-environment";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const gitEnv = withoutRepositoryGitEnv(process.env);

type HookGroup = { matcher?: string; hooks: { command: string }[] };
const settings = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8")) as {
  hooks: Record<string, HookGroup[] | undefined>;
};

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args],
    { cwd, encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

/** A cloud checkout with a remote, and a `pnpm` that only records its calls. */
function cloudContainer(directory: string) {
  const remote = join(directory, "remote.git");
  const checkout = join(directory, "checkout");
  const bin = join(directory, "bin");
  const calls = join(directory, "pnpm-calls");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\n[ "$1" = install ] || exit 0\necho "$*" >> "${calls}"\nexit "$PNPM_STATUS"\n`,
  );
  chmodSync(join(bin, "pnpm"), 0o755);
  git(directory, "init", "--bare", "--quiet", "--initial-branch=main", remote);
  const tree = git(remote, "hash-object", "-t", "tree", "-w", "--stdin");
  const advance = () => {
    const parent = spawnSync("git", ["rev-parse", "--verify", "--quiet", "main"], {
      cwd: remote,
      encoding: "utf8",
      env: gitEnv,
    }).stdout.trim();
    const parents = parent ? ["-p", parent] : [];
    const commit = git(remote, "commit-tree", tree, "-m", "base moved", ...parents);
    git(remote, "update-ref", "refs/heads/main", commit);
  };
  advance();
  git(directory, "clone", "--quiet", remote, checkout);

  return {
    checkout,
    remote,
    advance,
    /** Runs whatever `.claude/settings.json` registers for a session start. */
    start(source: string, installSucceeds: boolean) {
      writeFileSync(calls, "");
      let context = "";
      for (const group of settings.hooks.SessionStart ?? []) {
        if (group.matcher && !new RegExp(`^(?:${group.matcher})$`).test(source)) continue;
        for (const { command } of group.hooks) {
          context += spawnSync("sh", ["-c", command], {
            cwd: checkout,
            encoding: "utf8",
            env: {
              ...gitEnv,
              CLAUDE_CODE_REMOTE: "true",
              CLAUDE_PROJECT_DIR: root,
              MIGRATIONS_BASE_REF: "origin/main",
              PATH: `${bin}${delimiter}${process.env.PATH}`,
              PNPM_STATUS: installSucceeds ? "0" : "1",
              WALLIE_AGENT_HOOKS: "1",
              WALLIE_AGENT_SESSION_START: "1",
            },
            input: JSON.stringify({ cwd: checkout, hook_event_name: "SessionStart", source }),
          }).stdout;
        }
      }
      return { context, installs: readFileSync(calls, "utf8").split("\n").filter(Boolean) };
    },
  };
}

describe("cloud session start", () => {
  const DEPENDENCY_FILES = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"] as const;
  const step = fc.record({
    source: fc.constantFrom("startup", "resume"),
    baseMoves: fc.integer({ min: 0, max: 2 }),
    remoteDown: fc.boolean(),
    edited: fc.constantFrom(...DEPENDENCY_FILES, "README.md", undefined),
    nodeModulesLost: fc.boolean(),
    installSucceeds: fc.boolean(),
  });

  // Fix: 75697bdd (#1229)
  it("every session start brings origin/main to the remote tip or says it could not, and installs exactly when node_modules is not from a good install of the current dependency files", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("startup", "resume"),
        fc.array(step, { minLength: 1, maxLength: 3 }),
        (firstSource, later) => {
          const directory = mkdtempSync(join(tmpdir(), "wallie-cloud-start-"));
          try {
            const container = cloudContainer(directory);
            const files: Record<string, string> = {};
            const edit = (name: string, text: string) => {
              files[name] = text;
              writeFileSync(join(container.checkout, name), text);
            };
            for (const name of [...DEPENDENCY_FILES, "README.md"]) edit(name, "snapshot");
            const dependencies = () => DEPENDENCY_FILES.map((name) => files[name]).join("|");
            // The dependency files node_modules was last installed from.
            let installed: string | undefined;

            // A session restored from a snapshot older than the base branch.
            const stale = {
              source: firstSource,
              baseMoves: 1,
              remoteDown: false,
              edited: undefined,
              nodeModulesLost: true,
              installSucceeds: true,
            };
            for (const [index, session] of [stale, ...later].entries()) {
              for (let move = 0; move < session.baseMoves; move += 1) container.advance();
              if (session.edited) edit(session.edited, `edit ${index}`);
              if (session.nodeModulesLost) {
                const modules = join(container.checkout, "node_modules");
                rmSync(modules, { force: true, recursive: true });
                mkdirSync(modules);
                installed = undefined;
              }
              const before = git(container.checkout, "rev-parse", "origin/main");
              const away = `${container.remote}.away`;
              if (session.remoteDown) renameSync(container.remote, away);
              const { context, installs } = container.start(
                session.source,
                session.installSucceeds,
              );
              if (session.remoteDown) renameSync(away, container.remote);

              const after = git(container.checkout, "rev-parse", "origin/main");
              expect(after).toBe(
                session.remoteDown ? before : git(container.remote, "rev-parse", "main"),
              );
              expect(context.includes("Could not refresh origin/main")).toBe(session.remoteDown);

              const needed = installed !== dependencies();
              expect(installs).toEqual(needed ? ["install --frozen-lockfile"] : []);
              if (needed) installed = session.installSucceeds ? dependencies() : undefined;
              expect(context.includes("node_modules may not match")).toBe(
                needed && !session.installSucceeds,
              );
            }
          } finally {
            rmSync(directory, { force: true, recursive: true });
          }
        },
      ),
      { numRuns: 6 },
    );
  }, 30_000);
});

/**
 * A checkout with a change to check, and a `pnpm check:changed` that starts a
 * child, as the real one does. The child reports when it sees the lock free.
 */
function changedCheckout(directory: string) {
  const checkout = join(directory, "checkout");
  const bin = join(directory, "bin");
  const hooks = join(directory, "hooks");
  const lock = join(checkout, ".git/wallie-check-changed.lock");
  const started = join(directory, "started");
  const overlap = join(directory, "overlap");
  mkdirSync(bin);
  mkdirSync(join(checkout, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(checkout, "node_modules/.bin/tsx"), "");
  writeFileSync(join(checkout, "README.md"), "changed\n");
  git(checkout, "init", "--quiet", "--initial-branch=main");
  git(checkout, "commit", "--quiet", "--allow-empty", "--message", "base");
  writeFileSync(
    join(directory, "child"),
    `#!/bin/sh\ni=0\nwhile [ $i -lt 400 ]; do\n  [ -e "${lock}" ] || echo free >> "${overlap}"\n  echo $i > "${started}"\n  i=$((i+1))\n  sleep 0.02\ndone\n`,
  );
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\n[ "$1" = --version ] && exit 0\n[ -z "$CHECK_STATUS" ] || { echo "check output"; exit "$CHECK_STATUS"; }\nsh "${join(directory, "child")}" &\nwait\n`,
  );
  chmodSync(join(bin, "pnpm"), 0o755);

  return {
    lock,
    overlap,
    started,
    /**
     * Starts the hook with a check that exits with `status`, or hangs without
     * one. `stallMs` holds the hook up right after it starts the check.
     */
    stop({
      stallMs,
      status,
      timeoutMs = 60_000,
    }: {
      stallMs?: number;
      status?: number;
      timeoutMs?: number;
    }) {
      cpSync(join(root, ".claude/hooks"), hooks, { recursive: true });
      const source = readFileSync(join(hooks, "stop.mjs"), "utf8");
      const limit = /CHECK_TIMEOUT_MS = [\d_]+;/;
      expect(source).toMatch(limit);
      writeFileSync(
        join(hooks, "stop.mjs"),
        source.replace(limit, `CHECK_TIMEOUT_MS = ${timeoutMs};`),
      );
      if (stallMs) {
        const library = readFileSync(join(hooks, "lib.mjs"), "utf8");
        const started = /detached: true,.*\n\s*\}\);\n/;
        expect(library).toMatch(started);
        writeFileSync(
          join(hooks, "lib.mjs"),
          library.replace(
            started,
            (start) =>
              `${start}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${stallMs});\n`,
          ),
        );
      }
      const hook = spawn(process.execPath, [join(hooks, "stop.mjs")], {
        env: {
          ...gitEnv,
          CHECK_STATUS: status === undefined ? "" : String(status),
          MIGRATIONS_BASE_REF: "main",
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          WALLIE_AGENT_HOOKS: "1",
          WALLIE_AGENT_STOP_CHECK: "1",
        },
        stdio: ["pipe", "pipe", "ignore"],
      });
      let output = "";
      hook.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      hook.stdin.end(JSON.stringify({ cwd: checkout, hook_event_name: "Stop" }));
      return { hook, ended: once(hook, "close").then(() => output) };
    },
  };
}

describe("stop check", () => {
  async function withCheckout(
    use: (checkout: ReturnType<typeof changedCheckout>) => Promise<void>,
  ) {
    const directory = mkdtempSync(join(tmpdir(), "wallie-stop-check-"));
    try {
      await use(changedCheckout(directory));
    } finally {
      // Retry: when this fails, the check's child is still writing there.
      rmSync(directory, { force: true, maxRetries: 10, recursive: true, retryDelay: 100 });
    }
  }

  it.each(["reaches its time limit", "SIGTERM", "SIGINT", "SIGHUP"])(
    "ends the check with every process it started, and only those, before it frees the lock when it is stopped: %s",
    async (reason) => {
      await withCheckout(async (checkout) => {
        const bystander = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
        try {
          const timesOut = !reason.startsWith("SIG");
          const { hook, ended } = checkout.stop(timesOut ? { timeoutMs: 2_000 } : {});
          if (!timesOut) {
            await expect.poll(() => existsSync(checkout.started), { timeout: 10_000 }).toBe(true);
            hook.kill(reason as NodeJS.Signals);
          }
          expect(await ended).toBe("");
          expect(existsSync(checkout.started)).toBe(true);
          expect(existsSync(checkout.lock)).toBe(false);
          // Long enough for a child that is still running to see the free lock.
          await sleep(300);
          expect(existsSync(checkout.overlap)).toBe(false);
          expect([bystander.exitCode, bystander.signalCode]).toEqual([null, null]);
        } finally {
          bystander.kill();
        }
      });
    },
    30_000,
  );

  it("ends the check and frees the lock when the signal arrives right after the check starts", async () => {
    await withCheckout(async (checkout) => {
      const { hook, ended } = checkout.stop({ stallMs: 1_000 });
      await expect.poll(() => existsSync(checkout.started), { timeout: 10_000 }).toBe(true);
      hook.kill("SIGTERM");
      expect(await ended).toBe("");
      expect(existsSync(checkout.lock)).toBe(false);
      await sleep(300);
      expect(existsSync(checkout.overlap)).toBe(false);
    });
  }, 30_000);

  it("sends back exactly the checks that fail with status 1, and frees the lock whatever the status", async () => {
    for (const status of [0, 1, 2, 127]) {
      await withCheckout(async (checkout) => {
        const output = await checkout.stop({ status }).ended;
        if (status === 1) {
          expect(JSON.parse(output)).toMatchObject({
            decision: "block",
            reason: expect.stringContaining("check output"),
          });
        } else expect(output, `status ${status}`).toBe("");
        expect(existsSync(checkout.lock)).toBe(false);
      });
    }
  }, 30_000);
});
