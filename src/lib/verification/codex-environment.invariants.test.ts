import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { withoutRepositoryGitEnv } from "./git-environment";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  packageManager: string;
};
const environments = execFileSync("git", ["ls-files", ".codex/environments/*.toml"], {
  cwd: root,
  encoding: "utf8",
  env: withoutRepositoryGitEnv(process.env),
})
  .split("\n")
  .filter(Boolean)
  .map((path) => {
    const text = readFileSync(join(root, path), "utf8");
    return { path, script: /^\[setup\]\nscript = '''\n([\s\S]*?)'''/m.exec(text)?.[1] ?? "" };
  });

// A Corepack whose bundled signing keys predate the ones npm signs pnpm with.
const STALE_COREPACK = `echo "Error: Cannot find matching keyid" >&2; exit 1`;
// npm needs no such keys: it runs the package it is asked for.
const NPM = `[ "$1" = exec ] || exit 1
shift
package=
while [ "$1" != -- ]; do case $1 in --package=*) package=\${1#--package=} ;; esac; shift; done
shift 2
echo "$package $*" >> "$SANDBOX/installs"
pwd >> "$SANDBOX/directories"`;

describe("Codex environment setup", () => {
  // Fix: 2bc0eb91
  it("every Codex environment installs the lockfile with the pinned pnpm when Corepack's signing keys are stale, with or without a Corepack pnpm shim", () => {
    expect(environments.length).toBeGreaterThan(0);
    fc.assert(
      fc.property(
        fc.constantFrom(...environments),
        fc.boolean(),
        fc.boolean(),
        fc.stringMatching(/^[A-Za-z0-9]([A-Za-z0-9 ._'$&-]{0,12}[A-Za-z0-9])?$/),
        ({ script }, shimInstalled, hasLocalEnv, worktreeName) => {
          const directory = mkdtempSync(join(tmpdir(), "wallie-codex-setup-"));
          try {
            const bin = join(directory, "bin");
            const worktree = join(directory, "worktrees", worktreeName);
            const source = join(directory, "source");
            for (const path of [bin, worktree, source]) mkdirSync(path, { recursive: true });
            if (hasLocalEnv) writeFileSync(join(source, ".env.local"), "A=1\n");
            const commands = {
              corepack: STALE_COREPACK,
              npm: NPM,
              ...(shimInstalled ? { pnpm: STALE_COREPACK } : {}),
            };
            for (const [name, body] of Object.entries(commands)) {
              writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
              chmodSync(join(bin, name), 0o755);
            }
            spawnSync("bash", ["--noprofile", "--norc", "-c", script], {
              cwd: directory,
              env: {
                CODEX_SOURCE_TREE_PATH: source,
                CODEX_WORKTREE_PATH: worktree,
                PATH: `${bin}:/usr/bin:/bin`,
                SANDBOX: directory,
              } as unknown as NodeJS.ProcessEnv,
            });
            const read = (name: string) =>
              existsSync(join(directory, name))
                ? readFileSync(join(directory, name), "utf8").trim().split("\n")
                : [];
            expect(read("installs")).toEqual([`${packageManager} install --frozen-lockfile`]);
            expect(read("directories")).toEqual([worktree]);
            expect(existsSync(join(worktree, ".env.local"))).toBe(hasLocalEnv);
          } finally {
            rmSync(directory, { force: true, recursive: true });
          }
        },
      ),
      { numRuns: 20 },
    );
  }, 30_000);
});
