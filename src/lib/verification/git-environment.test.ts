import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { REPOSITORY_LOCAL_GIT_ENV, withoutRepositoryGitEnv } from "./git-environment";

/** Config injection Git also lists as local; the module keeps it on purpose. */
const KEPT_GIT_CONFIG_ENV = ["GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];

const PROBE = "WALLIE_GIT_ENV_ISOLATION_PROBE";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function temporary(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

// What the pipeline git tests do: a fixture source repository and a bare remote
// in a temp directory, using whatever environment the process inherited.
function runGitFixture(root: string, env: NodeJS.ProcessEnv = process.env) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "--bare", "--quiet", join(root, "remote.git"));
  git("init", "--quiet", "--initial-branch=main", join(root, "source"));
  git("-C", join(root, "source"), "config", "user.name", "Fixture");
  git("-C", join(root, "source"), "config", "user.email", "fixture@example.test");
  writeFileSync(join(root, "source", "source.txt"), "original\n");
  git("-C", join(root, "source"), "add", "source.txt");
  git("-C", join(root, "source"), "commit", "--quiet", "--message", "fixture");
}

function withoutColor(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy.FORCE_COLOR;
  return copy;
}

// A throwaway repository standing in for the checkout a hook runs in.
function targetRepository() {
  const root = temporary("wallie-git-env-target-");
  const env = withoutRepositoryGitEnv(process.env);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(root, "README.md"), "target\n");
  git("add", "README.md");
  git("-c", "user.name=Target", "-c", "user.email=target@example.test", "commit", "-qm", "target");
  const gitDir = join(root, ".git");
  const snapshot = () => {
    const index = join(gitDir, "index");
    return {
      config: readFileSync(join(gitDir, "config"), "utf8"),
      head: readFileSync(join(gitDir, "HEAD"), "utf8"),
      index: existsSync(index)
        ? createHash("sha256").update(readFileSync(index)).digest("hex")
        : null,
      refs: git("for-each-ref", "--format=%(refname) %(objectname)"),
      status: git("status", "--porcelain"),
    };
  };
  return {
    // What `git push` from a linked worktree hands its hooks.
    env: { GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index") },
    snapshot,
  };
}

describe("withoutRepositoryGitEnv", () => {
  it("covers every non-config variable Git clears before entering another repository", () => {
    const local = execFileSync("git", ["rev-parse", "--local-env-vars"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    expect(REPOSITORY_LOCAL_GIT_ENV).toEqual(
      expect.arrayContaining(local.filter((name) => !KEPT_GIT_CONFIG_ENV.includes(name))),
    );
  });

  it("drops repository bindings and keeps everything else", () => {
    const env = withoutRepositoryGitEnv({
      ...Object.fromEntries(REPOSITORY_LOCAL_GIT_ENV.map((name) => [name, "/elsewhere"])),
      GIT_AUTHOR_NAME: "kept",
      GIT_CONFIG_COUNT: "1",
      NODE_ENV: "test",
      PATH: "/usr/bin",
    });
    expect(env).toEqual({
      GIT_AUTHOR_NAME: "kept",
      GIT_CONFIG_COUNT: "1",
      NODE_ENV: "test",
      PATH: "/usr/bin",
    });
  });

  it("keeps a git fixture out of the repository named by GIT_DIR", () => {
    const target = targetRepository();
    const before = target.snapshot();
    runGitFixture(
      temporary("wallie-git-env-fixture-"),
      withoutRepositoryGitEnv({ ...process.env, ...target.env }),
    );
    expect(target.snapshot()).toEqual(before);

    // Control: the same fixture with the hook environment rewrites the target.
    runGitFixture(temporary("wallie-git-env-fixture-"), { ...process.env, ...target.env });
    expect(target.snapshot()).not.toEqual(before);
  });
});

describe("Vitest setup", () => {
  it.runIf(process.env[PROBE] === "1")("probe: runs a git fixture with the inherited env", () => {
    for (const name of REPOSITORY_LOCAL_GIT_ENV) expect(process.env[name]).toBeUndefined();
    runGitFixture(temporary("wallie-git-env-probe-"));
  });

  it("clears an inherited GIT_DIR before tests run git fixtures", () => {
    const target = targetRepository();
    const before = target.snapshot();
    const vitest = resolve("node_modules/vitest/vitest.mjs");
    const result = spawnSync(
      process.execPath,
      [
        vitest,
        "run",
        "--reporter=verbose",
        "src/lib/verification/git-environment.test.ts",
        "-t",
        "probe",
      ],
      {
        encoding: "utf8",
        // Any FORCE_COLOR (even "0") or CI turns color on; NO_COLOR wins.
        env: { ...withoutColor(process.env), ...target.env, [PROBE]: "1", NO_COLOR: "1" },
        timeout: 60_000,
      },
    );
    const stdout = stripVTControlCharacters(result.stdout);
    expect(result.status, `${stdout}\n${stripVTControlCharacters(result.stderr)}`).toBe(0);
    expect(stdout).toMatch(/probe: runs a git fixture/);
    expect(stdout).toMatch(/Tests\s+1 passed/);
    expect(target.snapshot()).toEqual(before);
  }, 60_000);
});
