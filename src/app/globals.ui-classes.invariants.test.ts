import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** `ui-*` names in component strings that are deliberately not classes a stylesheet defines. */
const withoutStyles: Record<string, string> = {
  "ui-primitives-showcase": "a module path, not a class",
  "ui-multi-select-backdrop": "a hook for tests, beside the styled ui-popup-sheet-backdrop",
  "ui-status-icon": "a hook for tests, styled by utilities",
  "ui-toast-": "the prefix of a composed tone class; the neutral tone keeps the base toast style",
};

describe("ui-* classes", () => {
  // Fix: cae60c58 (#1115)
  it("defines in a stylesheet every ui-* class a component names, apart from the listed unstyled names", () => {
    const source = join(process.cwd(), "src");
    const paths = readdirSync(source, { encoding: "utf8", recursive: true });
    const defined = new Set(
      paths
        .filter((path) => path.endsWith(".css"))
        .map((path) => readFileSync(join(source, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))
        .flatMap((css) => css.match(/(?<=\.)ui-[\w-]+/g) ?? []),
    );
    const used = new Map<string, string>();
    for (const path of paths) {
      if (!/\.tsx?$/.test(path) || /\.(test|fixtures|d)\.tsx?$/.test(path)) continue;
      const code = readFileSync(join(source, path), "utf8");
      if (!/\bui-/.test(code)) continue;
      const visit = (node: ts.Node) => {
        // String literals and every literal part of a template.
        if (
          ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddleOrTemplateTail(node)
        )
          for (const [name] of node.text.matchAll(/(?<![\w-])ui-[\w-]*/g)) used.set(name, path);
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(path, code, ts.ScriptTarget.Latest));
    }
    expect(used.size).toBeGreaterThan(50);
    expect(used.has("ui-button")).toBe(true);
    const undefinedNames = [...used].filter(([name]) => !defined.has(name));
    expect(undefinedNames.filter(([name]) => !(name in withoutStyles))).toEqual([]);
    expect(undefinedNames.map(([name]) => name).sort()).toEqual(Object.keys(withoutStyles).sort());
  });
});
