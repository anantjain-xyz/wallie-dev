import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = path.join(process.cwd(), "src");
const shellRoutes = path.join(src, "app/w/[workspaceSlug]/(app)");
const shell = path.join(src, "components/app-shell/shell-header.tsx");

function resolve(from: string, specifier: string) {
  if (!/^(@\/|\.)/.test(specifier)) return [];
  const base = specifier.startsWith("@/")
    ? path.join(src, specifier.slice(2))
    : path.resolve(path.dirname(from), specifier);
  const file = ["", ".tsx", ".ts", "/index.tsx", "/index.ts"]
    .map((suffix) => base + suffix)
    .find((name) => /\.tsx?$/.test(name) && existsSync(name) && statSync(name).isFile());
  if (!file && !/\.(css|json|svg|png)$/.test(specifier))
    throw new Error(`Cannot resolve ${specifier} from ${from}`);
  return file ? [file] : [];
}

/** The main landmarks a module writes, and every module it loads at runtime. */
function read(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const loaded: string[] = [];
  let mains = 0;
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typesOnly =
        clause?.isTypeOnly ||
        (named &&
          ts.isNamedImports(named) &&
          !clause.name &&
          named.elements.every(({ isTypeOnly }) => isTypeOnly));
      if (!typesOnly) loaded.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      loaded.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      loaded.push(node.arguments[0].text);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const role = node.attributes.properties.some(
        (attribute) =>
          ts.isJsxAttribute(attribute) && /^role=.*\bmain\b/.test(attribute.getText(source)),
      );
      if (node.tagName.getText(source) === "main" || role) mains += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { loaded: loaded.flatMap((specifier) => resolve(file, specifier)), mains };
}

describe("main landmark in the application shell", () => {
  // Fix: 23ac211f (#285)
  it("is written once, by the shell, and by no module that a route inside the shell loads", () => {
    const queue = readdirSync(shellRoutes, { encoding: "utf8", recursive: true })
      .filter((file) => /(^|\/)(page|layout|loading|error|not-found|template)\.tsx$/.test(file))
      .map((file) => path.join(shellRoutes, file));
    expect(queue.length).toBeGreaterThan(40);

    const mains = new Map<string, number>();
    const seen = new Set<string>();
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const code = read(file);
      if (code.mains) mains.set(file, code.mains);
      queue.push(...code.loaded);
    }
    expect(seen.has(path.join(src, "features/settings/settings-frame.tsx"))).toBe(true);
    expect([...mains].map(([file, count]) => [path.relative(src, file), count])).toEqual([
      [path.relative(src, shell), 1],
    ]);
  });
});
