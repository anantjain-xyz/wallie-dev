import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import vitestConfig from "../../../vitest.config";

/** These carry settings the user chose (`git -c`), not a repository. */
const configInjection = ["GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];
/** Git's own list of what ties a process to one repository. */
const bindings = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" })
  .split("\n")
  .filter((name) => name && !configInjection.includes(name));
const root = mkdtempSync(join(tmpdir(), "wallie-git-env-invariants-"));
const target = join(root, "target");
const cleanEnv = { ...process.env };

const fixture = `set -e
git init --bare --quiet remote.git
git init --quiet --initial-branch=main source
cd source
git config user.name Fixture
git config user.email fixture@example.test
echo original > source.txt
git add source.txt
git commit --quiet --message fixture
`;

/** The value a hook of the target repository would inherit for this variable. */
function bound(name: string) {
  const gitDirectory = join(target, ".git");
  const values: Record<string, string> = {
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDirectory, "objects"),
    GIT_COMMON_DIR: gitDirectory,
    GIT_DIR: gitDirectory,
    GIT_IMPLICIT_WORK_TREE: "0",
    GIT_INDEX_FILE: join(gitDirectory, "index"),
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OBJECT_DIRECTORY: join(gitDirectory, "objects"),
    GIT_PREFIX: "",
    GIT_REPLACE_REF_BASE: "refs/replace/",
    GIT_WORK_TREE: target,
  };
  return values[name] ?? join(gitDirectory, name.toLowerCase());
}
const environment = (names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, bound(name)]));

/** Every file of the target, its Git directory included. */
function snapshot() {
  return readdirSync(target, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path} ${readFileSync(path).toString("base64")}`);
}

let runs = 0;
function emptyDirectory() {
  const directory = join(root, `run-${(runs += 1)}`);
  mkdirSync(directory);
  return directory;
}

/** GIT_DIR and the index are what a push exports; the rest appears in some Git flows. */
const inherited = fc
  .tuple(
    fc.constantFrom<string[]>(["GIT_DIR"], ["GIT_DIR", "GIT_INDEX_FILE"], []),
    fc.subarray(bindings),
  )
  .map(([usual, others]) => [...new Set([...usual, ...others])]);

describe("git fixtures under a hook's environment", () => {
  beforeAll(() => {
    mkdirSync(target);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: target, env: cleanEnv, stdio: "pipe" });
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(target, "README.md"), "target\n");
    git("add", "README.md");
    git("-c", "user.name=Target", "-c", "user.email=t@example.test", "commit", "-qm", "target");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => rmSync(root, { force: true, recursive: true }));

  // Fix: 5d6452b7 (#1216). Runs the setup files that vitest.config.ts really lists.
  it("a Vitest fixture leaves the pushed repository unchanged for every repository-binding variable, alone or combined", async () => {
    const setupFiles = [vitestConfig.test?.setupFiles ?? []].flat();
    const before = snapshot();
    await fc.assert(
      fc.asyncProperty(inherited, async (names) => {
        vi.unstubAllEnvs();
        for (const [name, value] of Object.entries(environment(names))) vi.stubEnv(name, value);
        vi.resetModules();
        for (const file of setupFiles) {
          await import(/* @vite-ignore */ pathToFileURL(resolve(file)).href);
        }
        const result = spawnSync("sh", ["-c", fixture], {
          cwd: emptyDirectory(),
          encoding: "utf8",
        });
        expect(snapshot()).toEqual(before);
        expect(result.status, result.stderr).toBe(0);
      }),
      { examples: [[["GIT_DIR"]], ...bindings.map((name): [string[]] => [[name]])], numRuns: 20 },
    );
  }, 60_000);

  // Newer Git detaches this maintenance, so it writes while a test reads or removes the repository.
  it.each(["0", "1"])(
    "a Vitest fixture starts no background maintenance when it commits and fetches, with GIT_CONFIG_NOSYSTEM=%s",
    (noSystemConfig) => {
      const directory = emptyDirectory();
      const trace = join(directory, "trace.json");
      const receives = noSystemConfig === "0" ? "git push --quiet ../remote.git main\n" : "";
      const result = spawnSync(
        "sh",
        ["-c", `${fixture}${receives}git fetch --quiet ../source main\n`],
        {
          cwd: directory,
          encoding: "utf8",
          env: { ...process.env, GIT_CONFIG_NOSYSTEM: noSystemConfig, GIT_TRACE2_EVENT: trace },
        },
      );
      expect(result.status, result.stderr).toBe(0);
      const commands = readFileSync(trace, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { argv?: string[]; event: string })
        .filter(({ event }) => event === "start")
        .map(({ argv = [] }) => argv.slice(1).join(" "));
      expect(commands).toContain("commit --quiet --message fixture");
      expect(commands.filter((command) => /^(maintenance|gc)\b/.test(command))).toEqual([]);
    },
  );

  // Fix: 5d6452b7 (#1216). A stand-in pnpm runs the fixture in place of each step.
  it("a check:changed step leaves the pushed repository unchanged for every inherited binding", () => {
    const bin = join(root, "bin");
    const ran = join(root, "ran");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh\ncd "$(mktemp -d "${root}/step-XXXXXX")"\n${fixture}echo ran >> "${ran}"\n`,
    );
    chmodSync(join(bin, "pnpm"), 0o755);
    const before = snapshot();
    fc.assert(
      fc.property(fc.subarray(bindings), (others) => {
        rmSync(ran, { force: true });
        const result = spawnSync(
          process.execPath,
          [
            "--import",
            pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href,
            resolve("scripts/check-changed.ts"),
            "--base",
            "HEAD",
            "--committed",
          ],
          {
            cwd: target,
            encoding: "utf8",
            env: {
              ...cleanEnv,
              ...environment(["GIT_DIR", ...others]),
              PATH: `${bin}:${cleanEnv.PATH}`,
            },
          },
        );
        expect(snapshot()).toEqual(before);
        expect(result.status, result.stdout + result.stderr).toBe(0);
        // The two repository-wide steps always run.
        expect(readFileSync(ran, "utf8").trim().split("\n")).toHaveLength(2);
      }),
      { examples: [[[]], [bindings]], numRuns: 3 },
    );
  }, 60_000);
});
