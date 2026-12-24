import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withoutRepositoryGitEnv } from "./git-environment";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const gitEnv = withoutRepositoryGitEnv(process.env);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv }).split("\n").filter(Boolean);

describe("files that tools write into the checkout", () => {
  // An empty repository with this repository's root .gitignore.
  let checkout = "";
  beforeAll(() => {
    checkout = mkdtempSync(join(tmpdir(), "wallie-ignored-"));
    git(checkout, "init", "--quiet");
    copyFileSync(join(root, ".gitignore"), join(checkout, ".gitignore"));
    git(checkout, "add", ".gitignore");
  });
  afterAll(() => rmSync(checkout, { force: true, recursive: true }));

  /** What `git add --all` would commit after `files` are written. */
  function committed(files: Record<string, string>) {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(checkout, path)), { recursive: true });
      writeFileSync(join(checkout, path), content);
    }
    try {
      return git(checkout, "status", "--porcelain", "--untracked-files=all")
        .filter((line) => line.startsWith("??"))
        .map((line) => line.slice(3));
    } finally {
      for (const path of Object.keys(files)) {
        rmSync(join(checkout, path.split("/")[0]!), { force: true, recursive: true });
      }
    }
  }

  const name = fc.stringMatching(/^[a-z0-9]{1,8}(-[a-z0-9]{1,6})?$/);
  // Folder names carry a suffix, so no generated file shares a path with a folder.
  const folder = name.map((text) => `${text}_d`);
  const path = (extensions: string[]) =>
    fc
      .tuple(fc.array(folder, { maxLength: 3 }), name, fc.constantFrom(...extensions))
      .map(([folders, file, extension]) => [...folders, `${file}${extension}`].join("/"));

  // Fix: fc8b4abb (#74)
  it("whatever next dev or next build writes to next-env.d.ts and .next/, nothing becomes committable and nothing there is tracked", () => {
    expect(git(root, "ls-files", "next-env.d.ts", ".next")).toEqual([]);
    fc.assert(
      fc.property(
        fc.constantFrom("./.next/types/routes.d.ts", "./.next/dev/types/routes.d.ts"),
        fc.array(path([".js", ".d.ts", ".json", ""]), { maxLength: 4 }),
        (routes, outputs) => {
          const files: Record<string, string> = { "next-env.d.ts": `import "${routes}";\n` };
          for (const output of outputs) files[`.next/${output}`] = "generated";
          expect(committed(files)).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );
  }, 30_000);

  // Fix: 9779d92e (#174)
  it("no file below .wallie/ is tracked, and none written there becomes committable, at any depth or extension", () => {
    expect(git(root, "ls-files", ".wallie")).toEqual([]);
    fc.assert(
      fc.property(
        fc.array(path([".png", ".webm", ".json", ".md", ""]), { minLength: 1, maxLength: 5 }),
        (proofs) => {
          const files = Object.fromEntries(
            ["screenshots/linear-routing-saved-mobile.png", ...proofs].map((proof) => [
              `.wallie/${proof}`,
              "proof",
            ]),
          );
          expect(committed(files)).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );
  }, 30_000);
});
