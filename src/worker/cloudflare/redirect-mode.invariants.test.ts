import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const suffixes = ["", ".ts", ".tsx", ".mts", ".mjs", "/index.ts", "/index.tsx"];

function resolveImport(from: string, specifier: string) {
  if (!specifier.startsWith("@/") && !specifier.startsWith(".")) return undefined;
  const base = specifier.startsWith("@/")
    ? resolve("src", specifier.slice(2))
    : resolve(dirname(from), specifier);
  const target = suffixes
    .map((suffix) => base + suffix)
    .find((path) => existsSync(path) && statSync(path).isFile());
  if (!target) throw new Error(`${from} imports ${specifier}, which this scan cannot follow.`);
  return target;
}

/** Every module the Wrangler entry can load at runtime; `import type` and `export type` load nothing. */
function workerModules() {
  const config = ts.parseConfigFileTextToJson(
    "wrangler.jsonc",
    readFileSync("wrangler.jsonc", "utf8"),
  ).config as { main: string; alias: Record<string, string> };
  const queue = [config.main, ...Object.values(config.alias)].map((path) => resolve(path));
  const modules = new Map<string, string>();
  for (let path = queue.pop(); path; path = queue.pop()) {
    if (modules.has(path)) continue;
    const text = readFileSync(path, "utf8");
    modules.set(path, text);
    const runtimeText = text.replace(/^(?:import|export) type [^;]*;/gm, "");
    for (const { fileName } of ts.preProcessFile(runtimeText).importedFiles) {
      const target = resolveImport(path, fileName);
      if (target) queue.push(target);
    }
  }
  return modules;
}

/** The source text of every value given to a `redirect` property, in a literal or by assignment. */
function redirectValues(text: string) {
  if (!text.includes("redirect")) return [];
  const source = ts.createSourceFile("module.tsx", text, ts.ScriptTarget.Latest, true);
  const values: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === "redirect")
      values.push("shorthand");
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
      node.name.text === "redirect"
    )
      values.push(node.initializer.getText(source));
    // `init.redirect = …` and `init["redirect"] = …`
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ((ts.isPropertyAccessExpression(node.left) && node.left.name.text === "redirect") ||
        (ts.isElementAccessExpression(node.left) &&
          ts.isStringLiteralLike(node.left.argumentExpression) &&
          node.left.argumentExpression.text === "redirect"))
    )
      values.push(node.right.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return values;
}

describe("redirect modes in the Cloudflare worker", () => {
  // Fix: 71398acd (#1036), 68389271 (#719)
  it('gives every `redirect` option in a module the worker can load the literal "manual" or "follow"', () => {
    const modules = workerModules();
    const options = [...modules].flatMap(([path, text]) =>
      redirectValues(text).map((value) => `${relative(resolve("."), path)}: ${value}`),
    );

    // Workerd throws on any other mode; a value this scan cannot read is an offender too.
    expect(
      options.filter((option) => !/: "(?:manual|follow)"(?: as const)?$/.test(option)),
    ).toEqual([]);
    expect(modules.size).toBeGreaterThan(200);
    expect(options.length).toBeGreaterThan(5);
  });
});
