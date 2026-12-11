import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

// workerd throws on `redirect: "error"` while building a request, so a module
// the Cloudflare worker loads must not pass it. Follow the worker's imports
// from the Wrangler entry and inspect every source file it can load.

const extensions = ["", ".ts", ".tsx", ".mts", ".mjs", "/index.ts", "/index.tsx"];

function resolveSource(base: string) {
  for (const extension of extensions) {
    const path = base + extension;
    if (existsSync(path) && statSync(path).isFile()) return path;
  }
  return undefined;
}

function parse(path: string, text = readFileSync(path, "utf8")) {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

/** Module specifiers that survive compilation; type-only imports are erased. */
function runtimeImports(source: ts.SourceFile) {
  const specifiers: string[] = [];
  const typeOnly = (bindings: ts.NamedImportBindings | ts.NamedExportBindings | undefined) =>
    bindings !== undefined &&
    (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((element) => element.isTypeOnly);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause?.isTypeOnly && !(clause && !clause.name && typeOnly(clause.namedBindings)))
        specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      if (!node.isTypeOnly && !typeOnly(node.exportClause))
        specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

/** Lines that set a `redirect` property to the literal "error". */
function redirectErrorLines(source: ts.SourceFile) {
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
      node.name.text === "redirect"
    ) {
      let value = node.initializer;
      while (
        ts.isAsExpression(value) ||
        ts.isSatisfiesExpression(value) ||
        ts.isParenthesizedExpression(value)
      )
        value = value.expression;
      if (ts.isStringLiteralLike(value) && value.text === "error")
        lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

function workerSources() {
  const wranglerPath = resolve("wrangler.jsonc");
  const { config } = ts.parseConfigFileTextToJson(wranglerPath, readFileSync(wranglerPath, "utf8"));
  const aliases: Record<string, string> = config.alias;
  const queue = [config.main as string, ...Object.values(aliases)].map((path) => resolve(path));
  const sources = new Map<string, ts.SourceFile>();
  for (let path = queue.pop(); path; path = queue.pop()) {
    if (sources.has(path)) continue;
    const source = parse(path);
    sources.set(path, source);
    for (const specifier of runtimeImports(source)) {
      const target = specifier.startsWith("@/")
        ? resolveSource(resolve("src", specifier.slice(2)))
        : specifier.startsWith(".")
          ? resolveSource(resolve(dirname(path), specifier))
          : undefined;
      if (target) queue.push(target);
    }
  }
  return sources;
}

it('recognizes a literal `redirect: "error"` and nothing else', () => {
  const source = parse(
    "sample.ts",
    [
      'fetch(url, { redirect: "error" });',
      "fetch(url, { 'redirect': 'error' as const });",
      'fetch(url, { redirect: ("error" satisfies RequestRedirect) });',
      'fetch(url, { redirect: "manual" });',
      'const sandboxScript = `fetch(url, { redirect: "error" })`;',
      'const unrelated = { status: "error" };',
    ].join("\n"),
  );
  expect(redirectErrorLines(source)).toEqual([1, 2, 3]);
});

it('keeps `redirect: "error"` out of every module the Cloudflare worker can load', () => {
  const sources = workerSources();
  const paths = [...sources.keys()].map((path) => relative(resolve("."), path));
  // The walk must reach deep runtime imports, or the check below proves nothing.
  expect(paths.length).toBeGreaterThan(200);
  expect(paths).toEqual(
    expect.arrayContaining([
      "cloudflare/index.ts",
      "src/worker/loop.ts",
      "src/features/github/sandbox-token.ts",
      "src/lib/connectors/slack/outbound-transport.ts",
    ]),
  );

  const offenders = [...sources].flatMap(([path, source]) =>
    redirectErrorLines(source).map((line) => `${relative(resolve("."), path)}:${line}`),
  );
  // Use fetchRefusingRedirects from @/lib/http/refuse-redirects instead.
  expect(offenders).toEqual([]);
});
