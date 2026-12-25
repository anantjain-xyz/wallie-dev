import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "@/app/stylesheet.fixtures";

const parse = (path: string, text: string) =>
  ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
function sourcesWith(pattern: RegExp) {
  return sourceFiles(/\.tsx?$/).flatMap((path) => {
    const text = readFileSync(path, "utf8");
    return pattern.test(text)
      ? [{ file: parse(path, text), path: relative(sourceRoot, path) }]
      : [];
  });
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}
const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** The hook a call names, `useEffect` for both `useEffect(…)` and `React.useEffect(…)`. */
function hookOf(call: ts.CallExpression) {
  const callee = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name
    : call.expression;
  return ts.isIdentifier(callee) && /^use[A-Z]/.test(callee.text) ? callee.text : null;
}

const isImported = (name: string, file: ts.SourceFile) =>
  file.statements.some((statement) => {
    const bindings = ts.isImportDeclaration(statement) && statement.importClause?.namedBindings;
    return (
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some((element) => element.name.text === name)
    );
  });

const booleanOf = ({ kind }: ts.Node) =>
  kind === ts.SyntaxKind.TrueKeyword
    ? true
    : kind === ts.SyntaxKind.FalseKeyword
      ? false
      : undefined;

/** Assignments to `name.current` in a node, as [name, boolean literal or undefined]. */
function flagWrites(node: ts.Node) {
  const writes: [name: string, value: boolean | undefined][] = [];
  walk(node, (at) => {
    if (
      ts.isBinaryExpression(at) &&
      at.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(at.left) &&
      at.left.name.text === "current"
    )
      writes.push([at.left.expression.getText(), booleanOf(at.right)]);
  });
  return writes;
}

/** The cleanup functions an effect can return, from any branch, resolved when only named. */
function cleanupsOf(effect: ts.ArrowFunction | ts.FunctionExpression, file: ts.SourceFile) {
  const returned: ts.Expression[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression);
    ts.forEachChild(node, collect);
  };
  if (ts.isBlock(effect.body)) collect(effect.body);
  else returned.push(effect.body);
  return returned.flatMap((cleanup): ts.Node[] => {
    if (!ts.isIdentifier(cleanup) || cleanup.text === "undefined") return [cleanup];
    const named: ts.Node[] = [];
    walk(file, (node) => {
      if (
        (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) &&
        node.name?.getText() === cleanup.text
      )
        named.push(node);
    });
    if (named.length === 0) throw new Error(`${file.fileName}: unknown cleanup ${cleanup.text}`);
    return named;
  });
}

describe("flags that effect cleanups flip", () => {
  // Fix: 49448449 (#116)
  it("are flipped back when the same effect runs again, so a StrictMode remount starts clean, unless the cleanup only returns a flag to its first value and other code raises it", () => {
    const flips: { flag: string; reset: boolean }[] = [];
    for (const { file, path } of sourcesWith(/use(Layout|Insertion)?Effect\b/)) {
      const initial = new Map<string, boolean | undefined>();
      walk(file, (node) => {
        if (ts.isVariableDeclaration(node) && node.initializer) {
          const call = node.initializer;
          if (ts.isCallExpression(call) && hookOf(call) === "useRef" && call.arguments[0])
            initial.set(node.name.getText(), booleanOf(call.arguments[0]));
        }
      });
      const everyWrite = flagWrites(file);
      walk(file, (node) => {
        if (
          !ts.isCallExpression(node) ||
          !/^use(Layout|Insertion)?Effect$/.test(hookOf(node) ?? "")
        )
          return;
        const effect = node.arguments[0];
        if (!effect || !isFunction(effect)) {
          // A function of another module cannot name this component's refs.
          if (effect && ts.isIdentifier(effect) && isImported(effect.text, file)) return;
          throw new Error(`${path}: cannot read ${node.getText().slice(0, 80)}`);
        }
        const cleanups = cleanupsOf(effect, file);
        // What the effect itself runs on every mount, not the callbacks it creates.
        const onMount = ts.isBlock(effect.body)
          ? effect.body.statements
              .filter((at) => ts.isExpressionStatement(at) || ts.isIfStatement(at))
              .filter((at) => !(ts.isExpressionStatement(at) && ts.isCallExpression(at.expression)))
              .flatMap(flagWrites)
          : [];
        for (const cleanup of cleanups)
          for (const [name, value] of flagWrites(cleanup)) {
            if (value === undefined) continue;
            const raises = ([other, set]: [string, boolean | undefined]) =>
              other === name && set !== value;
            flips.push({
              flag: `${path} ${name}`,
              reset:
                onMount.some(raises) || (initial.get(name) === value && everyWrite.some(raises)),
            });
          }
      });
    }
    expect(flips.length).toBeGreaterThan(1);
    expect(flips.filter(({ reset }) => !reset).map(({ flag }) => flag)).toEqual([]);
  });
});

describe("effect events", () => {
  // Fix: e8e74a4c (#4)
  it("never appear in a dependency array of any hook, in every module that uses useEffectEvent", () => {
    const listed: string[] = [];
    let events = 0;
    for (const { file, path } of sourcesWith(/useEffectEvent\b/)) {
      // An event is visible in the function that declares it.
      const declared: { name: string; scope: ts.Node }[] = [];
      walk(file, (node) => {
        if (!ts.isCallExpression(node) || hookOf(node) !== "useEffectEvent") return;
        const declaration = node.parent;
        if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name))
          throw new Error(
            `${path}: an effect event without a name: ${node.getText().slice(0, 80)}`,
          );
        declared.push({
          name: declaration.name.text,
          scope: declaration.parent.parent.parent,
        });
      });
      events += declared.length;
      walk(file, (node) => {
        if (!ts.isCallExpression(node) || !hookOf(node)) return;
        const dependencies = node.arguments.at(-1);
        if (!dependencies || !ts.isArrayLiteralExpression(dependencies)) {
          if (node.arguments.length > 1 && /(Effect|Memo|Callback)$/.test(hookOf(node)!))
            throw new Error(`${path}: cannot read the dependencies of ${hookOf(node)}`);
          return;
        }
        for (const { name, scope } of declared)
          if (node.pos >= scope.pos && node.end <= scope.end)
            walk(dependencies, (at) => {
              if (ts.isIdentifier(at) && at.text === name) listed.push(`${path}: ${name}`);
            });
      });
    }
    expect(events).toBeGreaterThan(5);
    expect(listed).toEqual([]);
  });
});
