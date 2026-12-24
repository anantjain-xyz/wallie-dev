import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { compile } from "tailwindcss";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Names in class lists that no stylesheet defines today, and why. */
const withoutStyles: Record<string, string> = {
  "artifact-heading-": "the prefix of artifact-heading-1 to artifact-heading-4",
  "bg-surface-overlay": "undefined: dev fixture only, renders transparent",
  "empty-state-graphic": "a hook, styled by utilities",
  neutral: "a toast tone compared with, not a class",
  "rounded-control": "undefined: bot cards and event rows render square corners",
  "sessions-ledger-cell-value": "a hook, styled by utilities",
  "type-title": "undefined: dev fixture headings only",
  "ui-multi-select-backdrop": "a hook for tests, beside the styled ui-popup-sheet-backdrop",
  "ui-status-icon": "a hook for tests, styled by utilities",
  "ui-toast-": "the prefix of a composed tone class",
};

const source = join(process.cwd(), "src");
const paths = readdirSync(source, { encoding: "utf8", recursive: true });

/** Every literal class name in className attributes, cn() calls and *Class(Name) constants. */
function classNamesIn(path: string, code: string) {
  const names: string[] = [];
  const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  const collect = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      names.push(...node.text.split(/\s+/).filter(Boolean));
    // The condition of a ternary, the arguments of another call and a lookup key are not classes.
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].forEach(collect);
    if (ts.isCallExpression(node) && node.expression.getText() !== "cn") return;
    if (ts.isElementAccessExpression(node)) return;
    if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) return;
    ts.forEachChild(node, collect);
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && /className$/i.test(node.name.getText()) && node.initializer)
      collect(node.initializer);
    else if (ts.isCallExpression(node) && node.expression.getText() === "cn")
      node.arguments.forEach(collect);
    else if (
      ts.isVariableDeclaration(node) &&
      /class(name)?$/i.test(node.name.getText()) &&
      node.initializer
    )
      collect(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** Every class a stylesheet has a selector for, unescaped: `\32 xl` is `2xl`. */
function definedIn(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const escape = /\\(?:([\da-f]{1,6})\s?|(.))/gi;
  return Array.from(text.matchAll(/\.((?:\\[\da-f]{1,6}\s?|\\.|[\w-]|[^\s!-~])+)/gi), ([, name]) =>
    name!.replace(escape, (_match, code?: string, character?: string) =>
      code ? String.fromCodePoint(parseInt(code, 16)) : character!,
    ),
  );
}

describe("class names", () => {
  // Fix: 8a2d574e (#1183)
  it("are defined by the Tailwind theme or a stylesheet wherever a component writes one, apart from the listed names", async () => {
    const used = new Map<string, string>();
    for (const path of paths) {
      if (!/\.tsx?$/.test(path) || /\.(test|fixtures|d)\.tsx?$/.test(path)) continue;
      const code = readFileSync(join(source, path), "utf8");
      if (/class/i.test(code)) for (const name of classNamesIn(path, code)) used.set(name, path);
    }
    const require = createRequire(import.meta.url);
    const globals = join(source, "app/globals.css");
    const compiler = await compile(readFileSync(globals, "utf8"), {
      base: dirname(globals),
      loadStylesheet: async (id) => {
        const path = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id);
        return { base: dirname(path), content: readFileSync(path, "utf8"), path };
      },
    });
    const defined = new Set([
      ...definedIn(compiler.build([...used.keys()])),
      ...paths
        .filter((path) => path.endsWith(".css"))
        .flatMap((path) => definedIn(readFileSync(join(source, path), "utf8"))),
    ]);
    expect(used.size).toBeGreaterThan(1500);
    expect(definedIn(compiler.build(["2xl:flex", "content-['→']"]))).toEqual(
      expect.arrayContaining(["2xl:flex", "content-['→']"]),
    );
    const undefinedNames = [...used].filter(([name]) => !defined.has(name));
    expect(undefinedNames.filter(([name]) => !(name in withoutStyles))).toEqual([]);
    expect(undefinedNames.map(([name]) => name).sort()).toEqual(Object.keys(withoutStyles).sort());
  });
});
