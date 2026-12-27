import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const source = join(process.cwd(), "src");
const paths = readdirSync(source, { encoding: "utf8", recursive: true });

/** Components given a transformed class, and what they render instead of a button. */
const notButtons: Record<string, string> = {
  "AlertDialogPrimitive.Content": "a div",
  ChevronDownIcon: "an svg",
  "DialogPrimitive.Content": "a div",
  "ToastPrimitive.Root": "a list item",
};

/** Classes whose resting rule moves an element with `transform`; `:active` rules are the presses. */
function transformedClasses(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const heads: string[] = [];
  const classes = new Set<string>();
  const withoutClass: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (!"{};".includes(character)) continue;
    const statement = text.slice(start, index).trim();
    start = index + 1;
    if (character === "{") {
      heads.push(statement);
      continue;
    }
    const moved = /^transform:(?!\s*none\b)/.test(statement);
    if (moved && !heads.some((head) => head.startsWith("@keyframes"))) {
      const selectors = heads.filter((head) => !head.startsWith("@")).join(" ");
      if (!selectors.includes(":active"))
        for (const selector of selectors.split(",")) {
          // The subject of the selector is its last compound; states of it count too.
          const subject = selector.trim().split(/[\s>+~]+/);
          const names = [...subject.at(-1)!.matchAll(/\.([\w-]+)/g)].map(([, name]) => name!);
          if (names.length === 0) withoutClass.push(selector.trim());
          for (const name of names) classes.add(name);
        }
    }
    if (character === "}") heads.pop();
  }
  return { classes: [...classes], withoutClass };
}

/** The element whose className holds a node, or null when the node is somewhere else. */
function classNameOwner(node: ts.Node) {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (ts.isJsxAttribute(parent))
      return /^className$/i.test(parent.name.getText()) ? parent.parent.parent : null;
  return null;
}

function isButton(element: ts.JsxOpeningLikeElement) {
  const tag = element.tagName.getText();
  const role = /\brole=(\{?["'`]button|\{(?!["'`]))/.test(element.attributes.getText());
  return tag === "button" || role || (!/^[a-z]+$/.test(tag) && !(tag in notButtons));
}

describe("the pressed-button transform", () => {
  // Fix: 28c065d0 (#1093)
  it("has no other transform to replace: no class that a stylesheet moves with `transform` is on a button", () => {
    const stylesheets = new Map(
      paths
        .filter((path) => path.endsWith(".css"))
        .map((path) => [
          basename(path),
          transformedClasses(readFileSync(join(source, path), "utf8")),
        ]),
    );
    expect([...stylesheets.values()].flatMap(({ withoutClass }) => withoutClass)).toEqual([]);
    const globals = stylesheets.get("globals.css")!.classes;
    // The scan reads nested and top-level rules: both of these are positioned this way today.
    expect(globals).toEqual(expect.arrayContaining(["ui-dialog-content", "ui-skip-link"]));
    // A leading dot makes it a selector, which puts the class on no element.
    const moved = new RegExp(`(?<![\\w.-])(${globals.join("|")})(?![\\w-])|\\[transform:`);

    const tags = new Set<string>();
    const problems: string[] = [];
    for (const path of paths) {
      if (!/\.tsx?$/.test(path) || /\.(test|fixtures|d)\.tsx?$/.test(path)) continue;
      const code = readFileSync(join(source, path), "utf8");
      const modules = new Map(
        Array.from(code.matchAll(/import (\w+) from "([^"]+\.module\.css)"/g), ([, name, file]) => [
          name!,
          stylesheets.get(basename(file!))!.classes,
        ]),
      );
      if (!moved.test(code) && ![...modules.values()].some(({ length }) => length > 0)) continue;
      const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        const text =
          ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddleOrTemplateTail(node)
            ? node.text
            : "";
        // A lookup by a computed name could be any class of the module.
        const local =
          (ts.isPropertyAccessExpression(node) &&
            modules.get(node.expression.getText())?.includes(node.name.text)) ||
          (ts.isElementAccessExpression(node) &&
            (modules.get(node.expression.getText())?.length ?? 0) > 0);
        if (moved.test(text) || local) {
          const owner = classNameOwner(node);
          const use = `${node.getText()} in ${path}`;
          if (!owner) problems.push(`not in a className, so its element is unknown: ${use}`);
          else if (isButton(owner)) problems.push(`on <${owner.tagName.getText()}>: ${use}`);
          else tags.add(owner.tagName.getText());
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(problems).toEqual([]);
    // The scan finds the uses there are, and the list of components has no stale entry.
    expect([...tags]).toEqual(expect.arrayContaining(["a", ...Object.keys(notButtons)]));
  });
});
