import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const extensions = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
const isSource = (path: string) => /\.tsx?$/.test(path) && !/\.(test|d)\.tsx?$/.test(path);

/** Modules that hold or parse the service-role key, the server environment or the secret key. */
const privileged = new Set([
  "src/env/server.ts",
  "src/lib/secrets/crypto.ts",
  "src/lib/supabase/admin-config.ts",
  "src/lib/supabase/admin.ts",
]);

const source = new Map(
  readdirSync(join(root, "src"), { encoding: "utf8", recursive: true })
    .map((path) => join("src", path))
    .filter(isSource)
    .map((path) => [path, readFileSync(join(root, path), "utf8")]),
);
const hasDirective = (path: string, directive: string) =>
  new RegExp(`^(?:\\s|//.*|/\\*[\\s\\S]*?\\*/)*["']${directive}["']`).test(source.get(path) ?? "");

const isServerOnly = (path: string) => /^import ["']server-only["']/m.test(source.get(path) ?? "");
const isExistingSource = (path: string) => /\.tsx?$/.test(path) && existsSync(path);

/** An import or export that names only types disappears when the module is compiled. */
function isErased(node: ts.ImportDeclaration | ts.ExportDeclaration) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const names = ts.isExportDeclaration(clause)
    ? clause.exportClause
    : clause.name
      ? undefined
      : clause.namedBindings;
  return (
    names !== undefined &&
    (ts.isNamedImports(names) || ts.isNamedExports(names)) &&
    names.elements.length > 0 &&
    [...names.elements].every((element) => element.isTypeOnly)
  );
}

/** Local modules that stay imported once types are erased; throws on a path it cannot resolve. */
function runtimeImports(path: string) {
  const text = source.get(path)!;
  const specifiers: string[] = [];
  const add = (node: ts.Node) => {
    if (!ts.isStringLiteralLike(node)) throw new Error(`${path}: imports a computed path`);
    specifiers.push(node.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]!);
    }
    ts.forEachChild(node, visit);
  };
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier && !isErased(statement)) add(statement.moduleSpecifier);
    } else if (/\bimport\s*\(/.test(text)) {
      visit(statement);
    }
  }
  return specifiers
    .filter(
      (specifier) => /^(?:@\/|\.)/.test(specifier) && !/\.(css|json|svg|png)$/.test(specifier),
    )
    .map((specifier) => {
      const base = specifier.startsWith("@/")
        ? join(root, "src", specifier.slice(2))
        : resolve(root, dirname(path), specifier);
      const file = extensions.map((extension) => base + extension).find(isExistingSource);
      if (!file) throw new Error(`${path}: cannot resolve ${specifier}`);
      return relative(root, file);
    });
}

describe("browser import graph", () => {
  // Fix: 6a1eabb2 (#313)
  it("has no runtime import path from any client module to a privileged or server-only module", () => {
    const queue = [...source.keys()].filter((path) => hasDirective(path, "use client"));
    const parent = new Map<string, string | null>(queue.map((entry) => [entry, null]));
    expect(queue.length).toBeGreaterThan(100);

    const leaks: string[] = [];
    for (let path = queue.shift(); path; path = queue.shift()) {
      if (privileged.has(path) || isServerOnly(path)) {
        const chain = [path];
        for (let up = parent.get(path); up; up = parent.get(up)) chain.push(up);
        leaks.push(chain.reverse().join(" -> "));
        continue;
      }
      // A server action is a network call from the browser, not bundled code.
      if (hasDirective(path, "use server") || !source.has(path)) continue;
      for (const next of runtimeImports(path)) {
        if (parent.has(next)) continue;
        parent.set(next, path);
        queue.push(next);
      }
    }
    expect(leaks).toEqual([]);
  });

  // Fix: 6a1eabb2 (#313). The marker makes the build fail when a client module imports one of these.
  it("marks every privileged module, and every importer outside route handlers and the worker, as server-only", () => {
    const direct = [...source.keys()].filter(
      (path) =>
        privileged.has(path) ||
        (!/^src\/(?:worker\/|app\/.*\/route\.ts$)/.test(path) &&
          runtimeImports(path).some((target) => privileged.has(target))),
    );
    expect(direct).toEqual(expect.arrayContaining([...privileged]));
    expect(direct.filter((path) => !isServerOnly(path))).toEqual([]);
  });
});
