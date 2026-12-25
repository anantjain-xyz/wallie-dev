import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import ts from "typescript";

/** The tracked browser specs and their helpers. */
export function browserSpecFiles() {
  return execFileSync("git", ["ls-files", "e2e/*.ts", "e2e/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

export function parseSource(file: string) {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

export function walkSource(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => walkSource(child, visit));
}

/** Every `<receiver>.<method>(...)` call below a node. */
export function methodCalls(root: ts.Node, methods: string[]) {
  const calls: { call: ts.CallExpression; method: string }[] = [];
  walkSource(root, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text;
    if (methods.includes(method)) calls.push({ call: node, method });
  });
  return calls;
}

/**
 * Evaluates a spec's own source and returns functions it keeps to itself. Specs export nothing,
 * so this is the only way to call one of them; imports come from `modules`.
 */
export function loadSpecFunctions<Functions extends Record<string, unknown>>(
  file: string,
  names: (keyof Functions & string)[],
  modules: Record<string, unknown>,
): Functions {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const evaluate = new Function(
    "require",
    "exports",
    `${outputText}\nreturn { ${names.join(", ")} };`,
  ) as (load: (id: string) => unknown, exports: object) => Functions;
  return evaluate((id) => {
    if (!(id in modules)) throw new Error(`${file} imports ${id}, which the test does not provide`);
    return modules[id];
  }, {});
}
