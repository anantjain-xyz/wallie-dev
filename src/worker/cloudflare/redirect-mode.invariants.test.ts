import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { reachableModules } from "../../../test/support/runtime-modules";

/** Every module the Wrangler entry can load at runtime, with its text. */
function workerModules() {
  const config = ts.parseConfigFileTextToJson(
    "wrangler.jsonc",
    readFileSync("wrangler.jsonc", "utf8"),
  ).config as { main: string; alias: Record<string, string> };
  const paths = [config.main, ...Object.values(config.alias)].flatMap((path) =>
    reachableModules(resolve(path)),
  );
  return new Map(paths.map((path) => [path, readFileSync(path, "utf8")]));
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

    // Workerd throws on any other mode, so refuse redirects with fetchRefusingRedirects
    // from @/lib/http/refuse-redirects; a value this scan cannot read is an offender too.
    expect(
      options.filter((option) => !/: "(?:manual|follow)"(?: as const)?$/.test(option)),
    ).toEqual([]);
    expect(modules.size).toBeGreaterThan(200);
    expect(options.length).toBeGreaterThan(5);
  });
});
