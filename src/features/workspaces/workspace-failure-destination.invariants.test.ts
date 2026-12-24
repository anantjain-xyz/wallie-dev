import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = process.cwd();
// The run detail boundary parses its list filters with a schema. It loads only with that route.
const readsSchemas = ["src/app/w/[workspaceSlug]/(app)/runs/[runId]/error.tsx"];
const errorBoundaries = readdirSync("src/app", { encoding: "utf8", recursive: true })
  .filter((file) => ["error.tsx", "global-error.tsx"].includes(path.basename(file)))
  .map((file) => path.join("src/app", file))
  .filter((file) => !readsSchemas.includes(file))
  .sort();

/** The modules a file loads in the browser with its first chunk: no type-only and no dynamic imports. */
function staticImports(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier } = statement;
    if (!moduleSpecifier || !ts.isStringLiteral(moduleSpecifier)) return [];
    const names = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : statement.exportClause;
    const typeOnly = ts.isImportDeclaration(statement)
      ? statement.importClause?.isTypeOnly
      : statement.isTypeOnly;
    const everyNameIsType =
      names !== undefined &&
      (ts.isNamedImports(names) || ts.isNamedExports(names)) &&
      !(ts.isImportDeclaration(statement) && statement.importClause?.name) &&
      names.elements.length > 0 &&
      names.elements.every((name) => name.isTypeOnly);
    return typeOnly || everyNameIsType ? [] : [moduleSpecifier.text];
  });
}

function resolveLocal(from: string, specifier: string) {
  const base = specifier.startsWith("@/")
    ? path.join(root, "src", specifier.slice(2))
    : path.resolve(path.dirname(from), specifier);
  const file = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((suffix) => base + suffix)
    .find((candidate) => /\.\w+$/.test(candidate) && existsSync(candidate));
  if (!file) throw new Error(`Cannot resolve ${specifier} from ${path.relative(root, from)}`);
  return file;
}

/** Each package the entry loads, with the import chain that first reaches it. */
function reachablePackages(entry: string) {
  const packages = new Map<string, string[]>();
  const chains = new Map([[path.join(root, entry), [entry]]]);
  for (const [file, chain] of chains) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const specifier of staticImports(file)) {
      if (!specifier.startsWith("@/") && !specifier.startsWith(".")) {
        if (!packages.has(specifier)) packages.set(specifier, chain);
        continue;
      }
      const target = resolveLocal(file, specifier);
      if (!chains.has(target)) chains.set(target, [...chain, path.relative(root, target)]);
    }
  }
  return packages;
}

describe("error boundary bundles", () => {
  it("finds the workspace error boundary", () => {
    expect(errorBoundaries).toContain("src/app/w/[workspaceSlug]/(app)/error.tsx");
  });

  // Fix: 7c6dccb4 (#843)
  it.each(errorBoundaries)(
    "loads no Zod schema with an error boundary other than run detail: %s",
    (boundary) => {
      const packages = reachablePackages(boundary);
      expect(packages.size).toBeGreaterThan(0);
      const zod = [...packages].filter(([name]) => name === "zod" || name.startsWith("zod/"));
      expect(zod, "import chain to zod").toEqual([]);
    },
  );
});
