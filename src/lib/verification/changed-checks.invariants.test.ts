import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import fc from "fast-check";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { planChangedChecks } from "./changed-checks";

/** Repository files that eslint.config.mjs reads: its own imports and URLs, and tsconfig parents. */
function eslintConfigurationFiles() {
  const files = new Set<string>();
  const queue = ["eslint.config.mjs"];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    const text = readFileSync(join(process.cwd(), file), "utf8");
    const references = file.endsWith(".json")
      ? [(ts.parseConfigFileTextToJson(file, text).config as { extends?: string }).extends ?? ""]
      : [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\bnew URL\(\s*)["'](\.[^"']+)["']/g)].map(
          (match) => match[1]!,
        );
    for (const reference of references.filter((path) => path.startsWith("."))) {
      const target = posix.join(posix.dirname(file), reference);
      expect(existsSync(join(process.cwd(), target)), `${file} reads ${target}`).toBe(true);
      queue.push(target);
    }
  }
  return [...files];
}

const otherFile = fc.constantFrom(
  "README.md",
  "docs/development/verification.md",
  "src/lib/utils.ts",
  "src/app/page.tsx",
  "cloudflare/index.ts",
  "docs/tsconfig.json",
  "supabase/tests/a.sql",
);
const lintArguments = (changed: string[], deleted: string[]) =>
  planChangedChecks({ changed, db: false, deleted, tests: true }).steps.find(
    ({ id }) => id === "lint",
  )?.args ?? [];

describe("changed-file lint plan", () => {
  // Fix: 75c66ee7 (#1156)
  it("lints the whole repository when any file that the ESLint configuration reads changes or is deleted, whatever else changed", () => {
    const files = eslintConfigurationFiles();
    expect(files).toEqual(expect.arrayContaining(["eslint.config.mjs", "tsconfig.json"]));
    for (const file of files) {
      fc.assert(
        fc.property(fc.array(otherFile), fc.boolean(), (others, gone) => {
          const args = gone ? lintArguments(others, [file]) : lintArguments([...others, file], []);
          expect(args, file).toContain(".");
        }),
        { numRuns: 20 },
      );
    }
  });

  it("lints only the changed files when none of them configures ESLint", () => {
    fc.assert(
      fc.property(fc.uniqueArray(otherFile), (others) => {
        const args = lintArguments(others, []);
        const linted = args.slice(args.indexOf("--") + 1);
        expect(args).not.toContain(".");
        expect(linted).toEqual(others.filter((file) => /\.tsx?$/.test(file)).sort());
      }),
    );
  });
});
