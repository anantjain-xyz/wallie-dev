import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import ts from "typescript";
import { expect, it } from "vitest";

import { reachableModules } from "../../../test/support/runtime-modules";

const runsOnlyOnNode = "runs only on Node, whose fetch adds one";

/** Files the property does not cover yet, each with the reason. */
const uncovered: Record<string, string> = {
  "src/lib/factory-deployments/github-ingest.ts": runsOnlyOnNode,
  "src/lib/connectors/setup-providers.ts": runsOnlyOnNode,
  "src/lib/factory-benchmarks/qualified-sandbox-binding.ts": "names the origin, sends nothing",
};

const files = ["src", "cloudflare"]
  .flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: "utf8" }).map((path) => `${root}/${path}`),
  )
  .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$|\/tests\//.test(path));

/** Object literals that hold request headers for GitHub's REST or GraphQL API. */
function githubHeaders(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: { line: number; userAgent: string | undefined }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const values = new Map<string, ts.Expression>();
      for (const member of node.properties)
        if (
          ts.isPropertyAssignment(member) &&
          (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name))
        )
          values.set(member.name.text.toLowerCase(), member.initializer);
      const accept = values.get("accept");
      // Only a literal type of another service rules a header object out.
      const otherService =
        accept &&
        ts.isStringLiteralLike(accept) &&
        !accept.text.startsWith("application/vnd.github");
      if ((accept || values.has("authorization")) && !otherService) {
        const agent = values.get("user-agent");
        found.push({
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          userAgent: agent && ts.isStringLiteralLike(agent) ? agent.text.trim() : undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Fix: 0c6842dd (#607)
it("sends a nonempty User-Agent in every header object built for api.github.com, except in the files listed as uncovered", () => {
  const callers = files
    .map((file) => ({ file, text: readFileSync(file, "utf8") }))
    .filter(({ text }) => /api\.github\.com/.test(text));
  // The scan must reach every module the fix touched.
  expect(callers.map((caller) => caller.file)).toEqual(
    expect.arrayContaining([
      "src/features/github/oauth.ts",
      "src/features/github/pr-diff.ts",
      "src/features/github/pr-verification-api.ts",
      "src/lib/factory-context/github-source.ts",
      "src/lib/pipeline/canonical-pr-api.ts",
      "src/lib/pipeline/repository-context.ts",
      "src/lib/pipeline/source-delivery.ts",
      ...Object.keys(uncovered),
    ]),
  );

  const missing = callers
    .filter(({ file }) => !(file in uncovered))
    .flatMap(({ file, text }) => {
      const headers = githubHeaders(file, text);
      // A caller whose headers cannot be found cannot be classified, so it fails.
      if (!headers.length) return [`${file}: no GitHub request headers found`];
      return headers
        .filter((header) => !header.userAgent)
        .map((header) => `${file}:${header.line} sends no User-Agent`);
    });
  expect(missing).toEqual([]);
});

// Node's fetch adds a User-Agent; workerd's does not, and GitHub then answers 403.
it("lists as run only on Node no file that the Cloudflare worker can load", () => {
  const loaded = reachableModules(resolve("cloudflare/index.ts")).map((path) =>
    relative(resolve("."), path),
  );
  expect(loaded).toEqual(
    expect.arrayContaining([
      "src/lib/factory-context/github-source.ts",
      "src/lib/pipeline/repository-context.ts",
    ]),
  );
  expect(loaded.filter((file) => uncovered[file] === runsOnlyOnNode)).toEqual([]);
}, 30_000);
