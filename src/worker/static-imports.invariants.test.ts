import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";

import ts from "typescript";
import { expect, it } from "vitest";

const extensions = ["", ".ts", ".tsx", ".mts", ".mjs", "/index.ts", "/index.tsx"];

function resolveSource(base: string) {
  return extensions
    .map((extension) => base + extension)
    .find((path) => existsSync(path) && statSync(path).isFile());
}

/** Specifiers loaded as soon as the module loads: static imports and re-exports, not `import()`. */
function staticImports(path: string) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  return source.statements.flatMap((statement) => {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      const named = clause?.namedBindings;
      const erased =
        clause?.isTypeOnly ||
        (clause &&
          !clause.name &&
          named &&
          ts.isNamedImports(named) &&
          named.elements.length > 0 &&
          named.elements.every((element) => element.isTypeOnly));
      return erased ? [] : [statement.moduleSpecifier.text];
    }
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    )
      return [statement.moduleSpecifier.text];
    return [];
  });
}

/** Modules loaded at startup from `entry`, and every package each of them imports statically. */
function startupGraph(entry: string) {
  const modules = new Set<string>();
  const packages: { file: string; specifier: string }[] = [];
  const queue = [resolve(entry)];
  for (let path = queue.pop(); path; path = queue.pop()) {
    if (modules.has(path)) continue;
    modules.add(path);
    for (const specifier of staticImports(path)) {
      const local = specifier.startsWith("@/")
        ? resolve("src", specifier.slice(2))
        : specifier.startsWith(".")
          ? resolve(dirname(path), specifier)
          : undefined;
      if (local === undefined) {
        packages.push({ file: path, specifier });
        continue;
      }
      const target = resolveSource(local);
      if (!target) throw new Error(`Cannot follow ${specifier} from ${path}`);
      if (/\.[mt]sx?$/.test(target)) queue.push(target);
    }
  }
  return { modules, packages };
}

// Fix: c4dcb1dd (#69)
// Fix: 8362fdb0 (#563)
it("imports statically, in every module the worker loads at startup, only packages its CommonJS loader can resolve", () => {
  const { modules, packages } = startupGraph("src/worker/index.ts");
  const paths = [...modules].map((path) => relative(resolve("."), path));
  // The walk must reach deep modules, or the check below proves nothing.
  expect(paths.length).toBeGreaterThan(200);
  expect(paths).toEqual(
    expect.arrayContaining([
      "src/features/github/sandbox-token.ts",
      "src/lib/pipeline/processor.ts",
    ]),
  );
  expect(packages.length).toBeGreaterThan(50);

  const unloadable = packages.flatMap(({ file, specifier }) => {
    try {
      // tsx compiles the worker to CommonJS, so a static import is a require().
      createRequire(file).resolve(specifier);
      return [];
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      return [`${relative(resolve("."), file)} imports ${specifier}: ${code}`];
    }
  });
  expect(unloadable).toEqual([]);
});
