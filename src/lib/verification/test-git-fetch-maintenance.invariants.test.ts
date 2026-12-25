import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Calls that name `fetch` or `pull` without running git: mocks, assertions, literal lists. */
const NOT_A_COMMAND = new Set([
  "stubGlobal",
  "spyOn",
  "includes",
  "toContain",
  "toEqual",
  "map",
  "each",
]);

/** Fetches that may still start maintenance, per file. Only lower a count or remove a line. */
const EXCEPTIONS: Record<string, { count: number; reason: string }> = {
  "src/lib/sandbox/vercel.test.ts": { count: 1, reason: "the sandbox is a mock; no git runs" },
  "src/lib/repo-onboarding/planner.test.ts": { count: 1, reason: "a permission name, not git" },
  ...Object.fromEntries(
    Object.entries({
      "src/lib/factory-benchmarks/replay-sandbox.test.ts": 1,
      "src/lib/factory-workflows/join-git.test.ts": 1,
      "src/lib/pipeline/git-input.test.ts": 3,
      "src/lib/pipeline/retry-checkpoint-git.test.ts": 1,
      "src/lib/pipeline/source-checkpoint-push.test.ts": 1,
      "src/lib/pipeline/source-checkpoint.test.ts": 1,
      "src/lib/pipeline/source-delivery-git.test.ts": 1,
      "src/lib/sandbox/checkpoint-contract.test.ts": 1,
      "src/lib/verification/agent-hooks.test.ts": 1,
      "test/release/harness.ts": 1,
    }).map(([file, count]) => [file, { count, reason: "had no opt-out when this rule was added" }]),
  ),
};

function calleeName(call: ts.CallExpression): string {
  let callee: ts.Expression = call.expression;
  while (ts.isCallExpression(callee)) callee = callee.expression;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
}

/** Whether the node is a literal `fetch` or `pull`, or a script with a `git ... fetch` line. */
function namesFetch(node: ts.Node): boolean {
  if (ts.isLiteralTypeNode(node.parent)) return false;
  if (ts.isStringLiteralLike(node))
    return /^(?:fetch|pull)$|^\s*git\s.*\b(?:fetch|pull)\b/m.test(node.text);
  return (
    ts.isTemplateExpression(node) && /^\s*git\s.*\b(?:fetch|pull)\b/m.test(node.getText().slice(1))
  );
}

/**
 * Every literal in the file that can run `git fetch` or `git pull`. One that is not an argument
 * of a call in its own function is unclassified, and counts unless its statement opts out.
 */
function gitFetches(file: string): Array<{ line: number; maintenanceOff: boolean }> {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const fetches: Array<{ line: number; maintenanceOff: boolean }> = [];
  const visit = (node: ts.Node): void => {
    if (node.parent && namesFetch(node)) {
      let around = node.parent;
      while (!ts.isCallExpression(around) && !ts.isFunctionLike(around) && !ts.isStatement(around))
        around = around.parent;
      if (!ts.isCallExpression(around) || !NOT_A_COMMAND.has(calleeName(around))) {
        const command = around.getText();
        fetches.push({
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          maintenanceOff: /--no-auto-(?:maintenance|gc)\b|maintenance\.auto=(?:false|0)\b/.test(
            command,
          ),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return fetches;
}

describe("git fetches in tests", () => {
  // Fix: 93887585 (#628)
  it("every git fetch or pull a test runs turns background maintenance off, outside the listed older sites", () => {
    const files = execFileSync(
      "git",
      ["grep", "-lE", "fetch|pull", "--", "*.test.*", "*.spec.*", "*fixture*", "test/**", "e2e/**"],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
      .map((file) => ({ file, fetches: gitFetches(file) }));
    expect(files.some(({ fetches }) => fetches.length > 0)).toBe(true);
    const violations = files.flatMap(({ file, fetches }) => {
      const open = fetches.filter(({ maintenanceOff }) => !maintenanceOff);
      return open.length > (EXCEPTIONS[file]?.count ?? 0)
        ? [`${file}:${open.map(({ line }) => line).join(",")}`]
        : [];
    });
    expect(violations).toEqual([]);
  });
});
