import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandExitError } from "e2b";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createSessionSandbox } from "./index";
import { SANDBOX_PROVIDER_IDS, type SandboxCheckoutMode, type SandboxConnection } from "./types";

type Result = { exitCode: number; stderr: string; stdout: string };
type Machine = {
  directory: string;
  repo: string;
  /** Runs a provider command with real Git, in this machine's own directories. */
  run: (command: string, options?: { cwd?: string; env?: Record<string, string> }) => Result;
};

const mocked = vi.hoisted(() => ({ boot: undefined as unknown }));
const boot = (repoPath: string) => (mocked.boot as (repoPath: string) => Machine)(repoPath);

vi.mock("e2b", async (importOriginal) => ({
  ...(await importOriginal<typeof import("e2b")>()),
  Sandbox: {
    create: async () => {
      const machine = boot("/home/user/wallie/repo");
      return {
        commands: {
          run: async (
            command: string,
            options: { cwd: string; envs?: Record<string, string> },
          ) => ({
            kill: async () => true,
            wait: async () => {
              const result = machine.run(command, { cwd: options.cwd, env: options.envs });
              if (result.exitCode !== 0) throw new CommandExitError(result);
              return result;
            },
          }),
        },
        kill: async () => true,
        sandboxId: machine.directory,
      };
    },
  },
}));

vi.mock("@vercel/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/sandbox")>()),
  Sandbox: {
    create: async ({ source }: { source?: { revision: string; url: string } }) => {
      const machine = boot("/vercel/sandbox");
      // Vercel clones the named revision itself before the sandbox starts.
      if (source) {
        const clone = `git clone -q --depth 1 --branch '${source.revision}' '${source.url}' /vercel/sandbox`;
        const { exitCode, stderr } = machine.run(clone);
        if (exitCode !== 0) throw new Error(stderr);
      }
      return {
        name: machine.directory,
        runCommand: async (input: {
          args: string[];
          cwd: string;
          env?: Record<string, string>;
        }) => {
          const result = machine.run(input.args.at(-1)!, input);
          return {
            output: async (stream: "stderr" | "stdout") => result[stream],
            wait: async () => result,
          };
        },
        stop: async () => undefined,
      };
    },
  },
}));

vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    static createAxiosInstance = () => ({ defaults: {}, interceptors: { request: { use() {} } } });
    create = async () => {
      const machine = boot("/home/daytona/wallie/repo");
      let result: Result;
      return {
        delete: async () => undefined,
        id: machine.directory,
        process: {
          createSession: async () => undefined,
          deleteSession: async () => undefined,
          executeSessionCommand: async (_session: string, input: { command: string }) => {
            result = machine.run(input.command);
            return { cmdId: "command" };
          },
          getSessionCommand: async () => result,
          getSessionCommandLogs: async () => result,
        },
      };
    };
    async [Symbol.asyncDispose]() {}
  },
  DaytonaNotFoundError: class extends Error {},
}));

const connections: Record<(typeof SANDBOX_PROVIDER_IDS)[number], SandboxConnection> = {
  daytona: { credentials: { apiKey: "key-daytona" }, provider: "daytona", revision: "1" },
  e2b: { credentials: { apiKey: "key-e2b" }, provider: "e2b", revision: "1" },
  vercel: {
    credentials: { projectId: "project", teamId: "team", token: "key-vercel" },
    provider: "vercel",
    revision: "1",
  },
};

const git = (path: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-C", path, "-c", "user.name=Author", "-c", "user.email=author@example.com", ...args],
    {
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: "pipe",
    },
  ).trim();

let root: string;
let remote: string;
let machines = 0;
let booted: Machine;
/** Commits of the default branch, oldest first, then a rewrite with no shared history. */
const commits: string[] = [];

// Everything the setup script installs is stubbed. `npm` notes the commit it ran against.
const TOOLS = `
npm() { git -C "$REPO" rev-parse HEAD >> "$REPO.setup-heads"; }
for tool in corepack curl gh node playwright pnpm sudo swapon; do eval "$tool() { :; }"; done
export -f npm corepack curl gh node playwright pnpm sudo swapon
`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "wallie-setup-invariants-"));
  remote = join(root, "origin.git");
  const author = join(root, "author");
  execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", remote]);
  execFileSync("git", ["init", "-q", "--initial-branch=main", author]);
  // As on GitHub, any commit of the repository can be fetched.
  git(remote, "config", "uploadpack.allowAnySHA1InWant", "true");
  for (let index = 0; index < 4; index += 1) {
    if (index === 3) git(author, "checkout", "-q", "--orphan", "rewritten");
    writeFileSync(join(author, "app.txt"), `version ${index}\n`);
    git(author, "add", ".");
    git(author, "commit", "-qm", `Version ${index}`);
    commits.push(git(author, "rev-parse", "HEAD"));
    git(author, "push", "-q", remote, `HEAD:refs/keep/${index}`);
  }
  git(remote, "update-ref", "refs/heads/wallie/pr", commits[1]);
  mocked.boot = (repoPath: string): Machine => {
    const directory = join(root, `machine-${machines++}`);
    const repo = join(directory, "repo");
    mkdirSync(directory);
    booted = {
      directory,
      repo,
      run: (command, { cwd, env } = {}) => {
        const local = command
          .replaceAll(repoPath, repo)
          .replaceAll("https://github.com/acme/app.git", `file://${remote}`);
        const shell = spawnSync("bash", ["-c", `${TOOLS}\n${local}`], {
          cwd: cwd === repoPath ? repo : directory,
          encoding: "utf8",
          env: {
            GIT_CONFIG_NOSYSTEM: "1",
            HOME: directory,
            NODE_ENV: "test",
            PATH: process.env.PATH,
            REPO: repo,
            ...env,
          },
        });
        return { exitCode: shell.status ?? 1, stderr: shell.stderr, stdout: shell.stdout };
      },
    };
    return booted;
  };
});
afterAll(() => rmSync(root, { force: true, recursive: true }));

const defaultBranches = {
  "is unchanged": { main: 2 },
  "moved on": { main: 2 },
  "was deleted": {},
  "was renamed": { trunk: 2 },
  "was rewritten": { main: 3 },
} satisfies Record<string, { main?: number; trunk?: number }>;

function setDefaultBranch(branches: { main?: number; trunk?: number }) {
  for (const name of ["main", "trunk"] as const) {
    const index = branches[name];
    git(
      remote,
      ...(index === undefined
        ? ["update-ref", "-d", `refs/heads/${name}`]
        : ["update-ref", `refs/heads/${name}`, commits[index]]),
    );
  }
}

const request = (mode?: SandboxCheckoutMode) => ({
  agentProvider: "codex" as const,
  baseBranch: "main",
  branch: mode?.kind === "checkout-pr" ? mode.prBranch : "wallie/session",
  installationToken: "installation-token",
  mode,
  repoFullName: "acme/app",
  sessionId: "session",
});

describe("a session sandbox", () => {
  // Fix: ab8c5f8e (#572)
  it.each(
    SANDBOX_PROVIDER_IDS.flatMap((provider) =>
      (Object.keys(defaultBranches) as Array<keyof typeof defaultBranches>).map(
        (change) => [provider, change] as const,
      ),
    ),
  )(
    "pinned to a commit runs every setup command on that commit (%s, default branch %s)",
    async (provider, change) => {
      setDefaultBranch(defaultBranches[change]);
      // Every commit the job can have been pinned to before the change.
      for (const sha of change === "is unchanged" ? [commits[2]] : commits.slice(0, 2)) {
        const ref = "refs/heads/wallie/checkpoints/accepted";
        git(remote, "update-ref", ref, sha);
        for (const retained of [{}, { ref }]) {
          await createSessionSandbox({
            ...request({ kind: "checkpoint", sha, ...retained }),
            connection: connections[provider],
          });
          const setupHeads = readFileSync(`${booted.repo}.setup-heads`, "utf8").trim();
          expect(new Set(setupHeads.split("\n"))).toEqual(new Set([sha]));
          expect(git(booted.repo, "rev-parse", "HEAD")).toBe(sha);
          expect(git(booted.repo, "branch", "--show-current")).toBe("wallie/session");
        }
      }
    },
  );

  // Fix: 59503f56 (#179)
  it.each(
    [...SANDBOX_PROVIDER_IDS, "fake" as const].flatMap((provider) =>
      // The local fake has no remote to restore a checkpoint or a pull request from.
      (provider === "fake"
        ? (["fresh-branch"] as const)
        : (["fresh-branch", "checkout-pr", "checkpoint"] as const)
      ).map((kind) => [provider, kind] as const),
    ),
  )(
    "commits as a GitHub App bot account when the command names no identity (%s, %s)",
    async (provider, kind) => {
      setDefaultBranch({ main: 2 });
      const modes = {
        checkpoint: { kind: "checkpoint", sha: commits[0] },
        "checkout-pr": { kind: "checkout-pr", prBranch: "wallie/pr" },
        "fresh-branch": { kind: "fresh-branch" },
      } satisfies Record<typeof kind, SandboxCheckoutMode>;
      const sandbox = await createSessionSandbox({
        ...request(modes[kind]),
        ...(provider === "fake"
          ? { implementation: provider }
          : { connection: connections[provider] }),
      });
      const checkout = provider === "fake" ? sandbox.repoPath : booted.repo;
      // Git alone decides the identity: no `-c` options and no GIT_AUTHOR_* variables.
      // The fake also makes the first commit of its checkout itself.
      const made = provider === "fake" ? 2 : 1;
      const identities = execFileSync(
        "bash",
        [
          "-c",
          `git commit -q --allow-empty -m Work && git log -${made} --format='%an <%ae>|%cn <%ce>'`,
        ],
        {
          cwd: checkout,
          encoding: "utf8",
          env: { GIT_CONFIG_NOSYSTEM: "1", HOME: root, NODE_ENV: "test", PATH: process.env.PATH },
        },
      );
      await sandbox.stop();
      const commitsMade = identities.trim().split("\n");
      expect(commitsMade).toHaveLength(made);
      for (const identity of commitsMade) {
        const [author, committer] = identity.split("|");
        // GitHub maps `<user id>+<login>@users.noreply.github.com` to that account.
        expect(author).toMatch(/^([a-z0-9-]+\[bot\]) <\d+\+\1@users\.noreply\.github\.com>$/);
        expect(committer).toBe(author);
      }
    },
  );
});
