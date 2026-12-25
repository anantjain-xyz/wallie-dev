import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = path.join(process.cwd(), "src");
const app = path.join(src, "app");

type Module = { targets: number; rendered: string[] };
const modules = new Map<string, Module>();

function resolve(from: string, specifier: string) {
  if (!/^(@\/|\.)/.test(specifier)) return [];
  const base = specifier.startsWith("@/")
    ? path.join(src, specifier.slice(2))
    : path.resolve(path.dirname(from), specifier);
  return ["", ".tsx", ".ts", "/index.tsx", "/index.ts"]
    .map((suffix) => base + suffix)
    .filter((file) => /\.tsx?$/.test(file) && existsSync(file) && statSync(file).isFile())
    .slice(0, 1);
}

/** The `id="main-content"` elements a module writes, and the modules whose components it renders. */
function read(file: string): Module {
  const known = modules.get(file);
  if (known) return known;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const imports = new Map<string, string>();
  const entry: Module = { targets: 0, rendered: [] };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const { text } = node.moduleSpecifier;
      if (node.importClause?.name) imports.set(node.importClause.name.text, text);
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named))
        for (const { name } of named.elements) imports.set(name.text, text);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const specifier = imports.get(node.tagName.getText().split(".")[0]);
      if (specifier) entry.rendered.push(...resolve(file, specifier));
      if (/^<\w+[^>]*?\sid="main-content"/.test(node.getText())) entry.targets += 1;
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      entry.rendered.push(...resolve(file, node.arguments[0].text));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  modules.set(file, entry);
  return entry;
}

function composesTarget(files: string[]) {
  const seen = new Set<string>();
  const queue = [...files];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const { targets, rendered } = read(file);
    if (targets > 0) return true;
    queue.push(...rendered);
  }
  return false;
}

/** The page and every layout around it, up to the root layout that renders the skip link. */
function composition(page: string) {
  const layouts: string[] = [];
  for (let dir = path.dirname(page); dir.startsWith(app); dir = path.dirname(dir)) {
    layouts.push(...resolve(page, `./${path.relative(path.dirname(page), dir) || "."}/layout`));
  }
  return [page, ...layouts];
}

const pages = readdirSync(app, { recursive: true, encoding: "utf8" })
  .filter((file) => /(^|\/)page\.tsx$/.test(file) && !file.startsWith("dev/"))
  .map((file) => path.join(app, file));

describe("skip link target", () => {
  // Fix: 377c1da7 (#746)
  it("exists on every product route: the page or one of its layouts composes a main-content element", () => {
    expect(readFileSync(path.join(app, "layout.tsx"), "utf8")).toContain('href="#main-content"');
    expect(pages.length).toBeGreaterThan(20);
    const missing = pages.filter((page) => !composesTarget(composition(page)));
    expect(missing.map((page) => path.relative(app, page))).toEqual([]);
  });
});
