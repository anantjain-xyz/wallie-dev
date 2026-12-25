import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { methodCalls, parseSource, walkSource } from "./e2e-spec-source.fixtures";

/** Source files that mention some text, committed or not. */
function filesWith(text: string, ...paths: string[]) {
  const listed = ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...paths];
  return execFileSync("git", listed, { encoding: "utf8" })
    .split("\n")
    .filter((file) => file && readFileSync(file, "utf8").includes(text));
}

/** The JSX attribute's string, or the source of its expression. */
function attribute(element: ts.JsxOpeningLikeElement, name: string) {
  const found = element.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && property.name.getText() === name,
  )?.initializer;
  if (!found) return null;
  return ts.isStringLiteral(found) ? found.text : found.getText();
}

/** The labels of the native selects a file renders; null for one it can't name. */
function nativeSelects(file: string) {
  const selects: ts.JsxOpeningLikeElement[] = [];
  const labels = new Map<string, string>();
  walkSource(parseSource(file), (node) => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    if (node.tagName.getText() === "select") selects.push(node);
    const target = node.tagName.getText() === "label" && attribute(node, "htmlFor");
    if (target && ts.isJsxElement(node.parent))
      labels.set(
        target,
        node.parent.children
          .map((child) => child.getText())
          .join("")
          .trim(),
      );
  });
  return selects.map(
    (select) =>
      attribute(select, "aria-label") ?? labels.get(attribute(select, "id") ?? "") ?? null,
  );
}

/** The accessible name a query looks for, following a `const` to where it is set. */
function queriedName(target: ts.Expression): string | null {
  if (ts.isIdentifier(target)) {
    let latest: ts.Expression | null = null;
    walkSource(target.getSourceFile(), (node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText() === target.text)
        if (node.initializer && node.end < target.pos) latest = node.initializer;
    });
    return latest && queriedName(latest);
  }
  return (
    target.getText().match(/ByLabel(?:Text)?\(\s*"([^"]+)"/)?.[1] ??
    target.getText().match(/ByRole\(\s*"combobox",\s*\{[^}]*name: "([^"]+)"/)?.[1] ??
    null
  );
}

describe("tests that choose an option", () => {
  // Fix: c314710f (#857)
  it("use the native select helpers only on fields that the app, or the test itself, renders as a native select", () => {
    const native = filesWith("<select", "src/**/*.tsx")
      .filter((file) => !/\.(test|fixtures)\.tsx$/.test(file))
      .flatMap(nativeSelects);
    const uses = filesWith("selectOption", "src/**/*.test.ts", "src/**/*.test.tsx", "e2e").flatMap(
      (file) => {
        // A test can replace the shared picker with a native select of its own.
        const own =
          file.endsWith(".tsx") &&
          nativeSelects(file).length > 0 &&
          readFileSync(file, "utf8").includes('vi.mock("@/components/ui/select"');
        return methodCalls(parseSource(file), ["selectOption", "selectOptions"]).map(
          ({ call, method }) => {
            const receiver = (call.expression as ts.PropertyAccessExpression).expression;
            const name = queriedName(method === "selectOptions" ? call.arguments[0] : receiver);
            const field = name ?? `unreadable target: ${call.getText()}`;
            return {
              field: `${file}: ${field}`,
              isNative: name !== null && (own || native.includes(name)),
            };
          },
        );
      },
    );
    expect(uses).not.toEqual([]);
    expect(uses.filter(({ isNative }) => !isNative).map(({ field }) => field)).toEqual([]);
  });
});
