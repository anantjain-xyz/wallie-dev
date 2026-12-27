import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Imported functions a module calls: all of them, and those given the service-role client.
 * `unknown` lists every other use of that client, which this test could not follow.
 */
function importedCalls(path: string) {
  const file = fileURLToPath(new URL(path, import.meta.url));
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const imported = new Set<string>();
  const calls: { name: string; admin: boolean }[] = [];
  const unknown: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "admin") {
      const { parent } = node;
      const declared =
        (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.name === node;
      const passed =
        ts.isCallExpression(parent) &&
        parent.arguments[0] === node &&
        ts.isIdentifier(parent.expression) &&
        imported.has(parent.expression.text);
      if (!declared && !passed) unknown.push(parent.getText(source));
    }
    if (ts.isImportSpecifier(node)) imported.add(node.name.text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const [first] = node.arguments;
      const admin = first !== undefined && ts.isIdentifier(first) && first.text === "admin";
      calls.push({ name: node.expression.text, admin });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const work = calls.filter(({ name }) => imported.has(name));
  return {
    all: new Set(work.map(({ name }) => name)),
    database: new Set(work.filter(({ admin }) => admin).map(({ name }) => name)),
    unknown,
  };
}

// Database work that Cloudflare does through a different function.
const COUNTERPARTS = new Map([
  ["createScheduler", "dispatchWork"], // job claims
  ["startCursorAuthProcessor", "processClaimedCursorAuthFlow"],
  ["drainAuthoredFactoryWorkflowEntry", "drainAuthoredFactoryWorkflowBatch"],
  ["drainFactoryEventDeliveries", "requestFactoryEventDispatch"], // relayed to a route
]);

describe("Node and Cloudflare worker parity", () => {
  // Fix: ace7dc53 (#600)
  it("the Cloudflare worker calls every database task of the Node worker's loops and reconciliation sweep, or its named counterpart", () => {
    const sources = ["./index.ts", "./reconciliation.ts", "./connector-drains.ts"].map(
      importedCalls,
    );
    expect(sources.flatMap(({ unknown }) => unknown)).toEqual([]);
    const node = new Set(sources.flatMap(({ database }) => [...database]));
    // The tasks of these two are the ones read from reconciliation.ts and connector-drains.ts.
    node.delete("runReconciliation");
    node.delete("createConnectorDrains");
    const cloudflare = importedCalls("../../cloudflare/index.ts").all;
    expect(node.size).toBeGreaterThan(30);
    const missing = [...node].filter((name) => !cloudflare.has(COUNTERPARTS.get(name) ?? name));
    expect(missing.sort()).toEqual([]);
  });
});
