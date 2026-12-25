import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "@/app/stylesheet.fixtures";

const files = new Map(
  sourceFiles(/\.tsx?$/)
    .filter((path) => !path.endsWith(".d.ts"))
    .map((path) => [path, readFileSync(path, "utf8")]),
);

function resolveModule(from: string, specifier: string) {
  const base = specifier.startsWith("@/")
    ? join(sourceRoot, specifier.slice(2))
    : resolve(dirname(from), specifier);
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((extension) => base + extension)
    .find((path) => files.has(path));
}

const directiveOf = (path: string) =>
  files.get(path)!.match(/^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*["'](use \w+)["']/)?.[1];

/** A module's runtime imports, and every way it touches `process.env`. */
function inspect(path: string) {
  const text = files.get(path)!;
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const imports: string[] = [];
  const add = (specifier: string) => {
    if (!/^(@|\.\.?)\//.test(specifier) || /\.(css|json)$/.test(specifier)) return;
    const local = resolveModule(path, specifier);
    if (!local) throw new Error(`${path}: cannot follow the import of ${specifier}`);
    imports.push(local);
  };
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const names = clause?.namedBindings;
      const erased =
        clause?.isTypeOnly ||
        (clause &&
          !clause.name &&
          names &&
          ts.isNamedImports(names) &&
          names.elements.length > 0 &&
          names.elements.every(({ isTypeOnly }) => isTypeOnly));
      if (!erased) add((statement.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      if (statement.moduleSpecifier) add((statement.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  const dynamicReads: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (!argument || !ts.isStringLiteralLike(argument))
        throw new Error(`${path}: cannot follow ${node.getText().slice(0, 80)}`);
      add(argument.text);
    }
    if (ts.isIdentifier(node) && node.text === "process" && !ts.isPropertyAssignment(node.parent)) {
      // Next.js replaces only a literal `process.env.NAME`, and only for these names.
      const env = node.parent;
      const read = env.parent;
      const inlined =
        ts.isPropertyAccessExpression(env) &&
        env.expression === node &&
        env.name.text === "env" &&
        ts.isPropertyAccessExpression(read) &&
        read.expression === env &&
        /^(NEXT_PUBLIC_\w+|NODE_ENV)$/.test(read.name.text);
      if (!inlined) dynamicReads.push(read.getText().slice(0, 80));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { dynamicReads, imports };
}

describe("environment variables in browser code", () => {
  // Fix: 8f0dc9f7
  it("are read as a literal process.env.NAME that Next.js inlines, or not at all, in every module a client component loads", () => {
    const queue = [...files.keys()].filter((path) => directiveOf(path) === "use client");
    expect(queue.length).toBeGreaterThan(100);
    const loaded = new Set(queue);
    const violations: string[] = [];
    for (const path of queue) {
      const { dynamicReads, imports } = inspect(path);
      violations.push(...dynamicReads.map((read) => `${relative(sourceRoot, path)}: ${read}`));
      for (const next of imports)
        if (!loaded.has(next) && directiveOf(next) !== "use server") {
          loaded.add(next);
          queue.push(next);
        }
    }
    expect(violations).toEqual([]);
  });
});
