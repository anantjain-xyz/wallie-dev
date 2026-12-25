import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "@/app/stylesheet.fixtures";

/** Buttons that spread their action in, and what the spread holds. */
const SPREADS: Record<string, string> = {
  "components/insights/filter-bar.tsx": "FilterButton: the props of its caller",
  "components/ui/button.tsx": "Button: the props of its caller",
  "components/ui/filter-controls.tsx": "the props of its caller",
  "features/onboarding/step-footer.tsx": "a form to submit, or onContinue as onClick",
  "features/wallie/evidence-disclosure-button.tsx": "`shared`, with the disclosure's onClick",
};
/** Forms that render a submit button from a constant declared above their own <form>. */
const SUBMITS_FROM_CONSTANT = [
  "components/auth/auth-form.tsx",
  "features/factory-scorers/scorer-form.tsx",
];
/** Components that put the element passed as `trigger` inside a dialog trigger. */
const TRIGGER_OWNERS = ["DestructiveConfirmationDialog", "MarkRepositoryReadyDialog"];
/** Radix parts that open or close an overlay when their one `asChild` child is pressed. */
const ACTING_PARENT = /(?:Trigger|Close|Cancel|Action)$/;

/** The element, `next/form`, and the one local wrapper that renders its children in a form. */
const FORM = /^(?:form|Form|SelectionForm)$/;

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const attributesOf = (element: Opening) =>
  new Map(
    element.attributes.properties
      .filter(ts.isJsxAttribute)
      .map((attribute) => [attribute.name.getText(), attribute.initializer?.getText() ?? "true"]),
  );

/** The JSX element or attribute that receives this element, through conditions and fragments. */
function receiver(element: Opening): ts.Node {
  let node: ts.Node = ts.isJsxOpeningElement(element) ? element.parent.parent : element.parent;
  while (
    ts.isJsxExpression(node) ||
    ts.isConditionalExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isBinaryExpression(node) ||
    ts.isJsxFragment(node)
  )
    node = node.parent;
  return node;
}

function insideForm(element: Opening) {
  for (let node: ts.Node = element.parent; node; node = node.parent)
    if (ts.isJsxElement(node) && FORM.test(node.openingElement.tagName.getText())) return true;
  return false;
}

function acts(element: Opening, file: string): boolean {
  const attributes = attributesOf(element);
  if (attributes.has("onClick") || attributes.has("formAction")) return true;
  if (attributes.get("type") === '"submit"')
    return attributes.has("form") || insideForm(element) || SUBMITS_FROM_CONSTANT.includes(file);
  // Shown disabled, with the reason beside it: nothing to press.
  if (/^(?:true|\{true\})$/.test(attributes.get("disabled") ?? "")) return true;
  if (element.attributes.properties.some(ts.isJsxSpreadAttribute)) return file in SPREADS;
  const parent = receiver(element);
  if (ts.isJsxElement(parent)) {
    const { openingElement } = parent;
    const given = attributesOf(openingElement);
    return (
      given.has("asChild") &&
      (given.has("onSelect") || ACTING_PARENT.test(openingElement.tagName.getText()))
    );
  }
  return (
    ts.isJsxAttribute(parent) &&
    parent.name.getText() === "trigger" &&
    TRIGGER_OWNERS.includes(parent.parent.parent.tagName.getText())
  );
}

describe("buttons", () => {
  // Fix: de72c359
  it("all do something: every <button> and <Button> outside the /dev galleries has a click handler, submits a form, opens or closes an overlay, or is always disabled", () => {
    const inert: string[] = [];
    let buttons = 0;
    for (const path of sourceFiles(/\.tsx$/)) {
      const file = relative(sourceRoot, path);
      if (file.endsWith("-showcase.tsx")) continue; // rendered only under /dev
      const text = readFileSync(path, "utf8");
      const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (
          (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          /^[bB]utton$/.test(node.tagName.getText())
        ) {
          buttons += 1;
          const { line } = source.getLineAndCharacterOfPosition(node.getStart());
          if (!acts(node, file)) inert.push(`${file}:${line + 1} ${node.getText().slice(0, 120)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(buttons).toBeGreaterThan(400);
    expect(inert).toEqual([]);
  }, 30_000);
});
