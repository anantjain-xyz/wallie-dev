import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Locator and matcher methods whose first argument is text the page must show. */
const TEXT_METHODS = new Set([
  "getByAltText",
  "getByLabel",
  "getByPlaceholder",
  "getByText",
  "getByTitle",
  "toContainText",
  "toHaveAccessibleName",
  "toHaveText",
]);

const ADJACENT = "the text of adjacent elements read as one string";
const COMPOSED = "part of a template the app fills with a name or number at run time";
const SCRIPTED = "text a fixture script or a test command writes at run time";
const STALE = "stale today: the app no longer renders this copy";
/** Expected texts with no single source string, as "<spec> › <text>". */
const UNRESOLVED: Record<string, string> = {
  "connector-settings.spec.ts › Linear statuses Choose statuses": ADJACENT,
  "factory-analytics.spec.ts › Environmentproduction": ADJACENT,
  "factory-benchmark-live-comparison.spec.ts › 2 trials will run · 0 left out": ADJACENT,
  "factory-inbox.spec.ts › Clarifications 0": ADJACENT,
  "factory-outcome-release.spec.ts › Complete coverageYes": ADJACENT,
  "factory-outcome-release.spec.ts › Environmentproduction": ADJACENT,
  "factory-overview.spec.ts › Environmentproduction": ADJACENT,
  "factory-overview.spec.ts › Paused: these times are from the last completed update.": ADJACENT,
  "factory-overview.spec.ts › Updating: these times are from the last completed update.": ADJACENT,
  "factory-scorer-governance.spec.ts › Uses rubric revision 3 · Existing sets keep their original rubric pin.":
    ADJACENT,
  "navigation-continuity.spec.ts › Select Search or press Enter. Results for “SSO”": ADJACENT,
  "onboarding-step-navigation.spec.ts › Sandbox Not finished": ADJACENT,
  "onboarding-step-navigation.spec.ts › Vercel Sandbox connected": ADJACENT,
  "onboarding-step-navigation.spec.ts › Verify Needs check": ADJACENT,
  "session-creation-preview.spec.ts › Acme Corp Current workspace": ADJACENT,
  "settings-retention.spec.ts › Transcripts 90 days 60 days": ADJACENT,
  "factory-benchmark-trial-evidence.spec.ts › Recorded invoice processing step 1": SCRIPTED,
  "factory-benchmark-trial-evidence.spec.ts › Recorded invoice processing step 35 API_KEY=[redacted]":
    SCRIPTED,
  "run-failure-guidance.spec.ts › Provider request failed (403). Authorization: Bearer [redacted]":
    SCRIPTED,
  "session-sdk-deferral.spec.ts › The checkout path waits on inventory, tax, and shipping before it can show a total.":
    SCRIPTED,
  "durable-run-history.spec.ts › This attempt has no accepted artifact.": STALE,
  "factory-benchmark-frontier.spec.ts › Measured cost is unavailable for one or more trials": STALE,
  "setup-outcomes.spec.ts › Saved 1 of 2 variables. Review the remaining rows and try again.":
    STALE,
  "setup-outcomes.spec.ts › Use each variable name once. Review the duplicate names before saving.":
    STALE,
  "connector-settings.spec.ts › Linear statuses 1 selected": ADJACENT,
  "factory-qualification.spec.ts › Pipeline Completed": ADJACENT,
  "onboarding-mutation-requests.spec.ts › Pipeline Not finished": ADJACENT,
  "comment-access.spec.ts › Comment not confirmed.": COMPOSED,
  "connector-setup-flow.spec.ts › Choose a team or project to map to Product factory.": COMPOSED,
  "factory-benchmark-comparison.spec.ts › 6 trials eligible · 6 left out": COMPOSED,
  "factory-improvement-workbench.spec.ts › prevents publication of revision 2": COMPOSED,
  "factory-model-routing.spec.ts › Hide Invoice delivery rule": COMPOSED,
  "factory-qualification.spec.ts › 2 of 2": COMPOSED,
  "factory-qualification.spec.ts › 2. Build": COMPOSED,
  "factory-reference.spec.ts › Agent CLI didn’t pass.": COMPOSED,
  "onboarding-mutation-requests.spec.ts › 1. Plan": COMPOSED,
  "session-optimistic-mutations.spec.ts › Review Plan v1": COMPOSED,
  "session-review-evidence.spec.ts › Review Land v1": COMPOSED,
  "session-sdk-deferral.spec.ts › Review Plan v1": COMPOSED,
  "concise-copy.spec.ts › Invite a workspace member": STALE,
  "session-specification.spec.ts › Stop failed.": STALE,
  "setup-outcomes.spec.ts › New variable name": STALE,
  "setup-outcomes.spec.ts › New variable value": STALE,
  "setup-outcomes.spec.ts › Remove variable row": STALE,
  "setup-outcomes.spec.ts › Repository environment variables": STALE,
  "setup-outcomes.spec.ts › Save variables": STALE,
  "setup-outcomes.spec.ts › Saved 1 environment variable.": STALE,
};

const ENTITIES: Record<string, string> = {
  "&#39;": "'",
  "&amp;": "&",
  "&apos;": "'",
  "&ldquo;": "“",
  "&nbsp;": " ",
  "&quot;": '"',
  "&rdquo;": "”",
  "&rsquo;": "’",
};

/** Playwright compares text without case or run lengths of white space. */
function normalize(text: string) {
  return text
    .replace(/&#?\w+;/gu, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function tracked(...patterns: string[]) {
  return execFileSync("git", ["ls-files", ...patterns], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

/** Text with `null` where the source puts a run-time value. */
type Composition = (string | null)[];

function composition(node: ts.Node): Composition {
  if (ts.isStringLiteralLike(node)) return [normalize(node.text)];
  if (ts.isJsxText(node)) {
    if (!node.text.trim() && node.text.includes("\n")) return [];
    return [normalize(node.text.replace(/^\s*\n\s*|\s*\n\s*$/gu, ""))];
  }
  if (ts.isTemplateExpression(node)) {
    return [
      normalize(node.head.text),
      ...node.templateSpans.flatMap((span) => [
        ...composition(span.expression),
        normalize(span.literal.text),
      ]),
    ];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [...composition(node.left), ...composition(node.right)];
  }
  if (ts.isJsxExpression(node)) return node.expression ? composition(node.expression) : [];
  if (ts.isParenthesizedExpression(node)) return composition(node.expression);
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.flatMap(composition);
  return [null];
}

function isComposite(node: ts.Node) {
  return (
    ts.isJsxElement(node) ||
    ts.isJsxFragment(node) ||
    ts.isTemplateExpression(node) ||
    ts.isBinaryExpression(node)
  );
}

function parse(file: string) {
  return ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function literalText(node: ts.Node) {
  return ts.isStringLiteralLike(node) || ts.isJsxText(node) ? normalize(node.text).trim() : "";
}

function literalsOf(source: ts.SourceFile) {
  const literals: { node: ts.Node; text: string }[] = [];
  walk(source, (node) => {
    const text = literalText(node);
    if (text) literals.push({ node, text });
  });
  return literals;
}

/** " or ", a full stop or a plural ending would let any words the app has count as copy. */
function isJoiner(fixed: string) {
  return /^[\s.]*$/u.test(fixed) || (/\p{L}/u.test(fixed) && !/\p{L}{3,}/u.test(fixed));
}

/** Everything the application can put on a page: whole strings and composed ones. */
function applicationCopy() {
  const literals = new Set<string>();
  const compositions = new Map<string, Composition>();
  for (const file of tracked("src/**/*.ts", "src/**/*.tsx")) {
    if (/\.test\.tsx?$/u.test(file)) continue;
    walk(parse(file), (node) => {
      const literal = literalText(node);
      if (literal) literals.add(literal);
      if (!isComposite(node)) return;
      const parts: Composition = [];
      for (const part of composition(node)) {
        const last = parts.at(-1);
        if (part === null && last === null) continue;
        if (typeof part === "string" && typeof last === "string") {
          parts[parts.length - 1] = last + part;
        } else parts.push(part);
      }
      if (parts.length > 0 && parts.length < 16) compositions.set(JSON.stringify(parts), parts);
    });
  }
  const text = [
    ...literals,
    ...[...compositions.values()].map((parts) => parts.map((part) => part ?? "\u0000").join("")),
  ].join("\n");
  const patterns = [...compositions.values()].flatMap((parts) => {
    const fixed = parts.filter((part): part is string => !!part?.trim());
    if (fixed.length === 0 || !parts.includes(null) || isJoiner(fixed.join(""))) return [];
    const source = parts.map((part) => (part === null ? "(.*?)" : escapeRegExp(part))).join("");
    return [
      {
        longest: fixed.sort((a, b) => b.length - a.length)[0]!.trim(),
        regex: new RegExp(`^\\s*${source}\\s*$`, "u"),
      },
    ];
  });
  return { literals, patterns, text };
}

function isTextProperty(property: ts.ObjectLiteralElementLike): property is ts.PropertyAssignment {
  return ts.isPropertyAssignment(property) && ["hasText", "name"].includes(property.name.getText());
}

/** Every literal a spec expects to be on the page; statements that expect absence are skipped. */
function expectedTexts(source: ts.SourceFile) {
  const expected: ts.StringLiteralLike[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (!node) return;
    if (ts.isStringLiteralLike(node)) expected.push(node);
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(add);
    else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(add);
  };
  walk(source, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text;
    if (TEXT_METHODS.has(method)) add(node.arguments[0]);
    const options = { filter: node.arguments[0], getByRole: node.arguments[1] }[method];
    if (options && ts.isObjectLiteralExpression(options)) {
      for (const property of options.properties) {
        if (isTextProperty(property)) add(property.initializer);
      }
    }
  });
  return expected.map((node) => {
    let statement: ts.Node = node;
    while (!ts.isStatement(statement)) statement = statement.parent;
    const absent = /\.not\.|toHaveCount\(\s*0,?\s*\)|toBeHidden/u.test(statement.getText(source));
    return { absent, node };
  });
}

/** Row labels and errors raised by database functions reach the page as they are. */
function databaseCopy() {
  return tracked("supabase/migrations")
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

describe("copy the browser specs expect", () => {
  // Fix: 749d011e (#933)
  // Fix: ca3ef936 (#1252)
  it("every literal text or accessible name an e2e spec expects to see comes from application source or fixture data, outside the named exceptions", () => {
    const app = applicationCopy();
    const fixtureData = normalize(
      [
        "supabase/seed.sql",
        ...tracked("e2e/helpers", "e2e/fixtures/**/*.psql", "e2e/fixtures/**/*.sql"),
      ]
        .map((file) => readFileSync(file, "utf8"))
        .join("\n"),
    );
    const database = databaseCopy();
    const missing: string[] = [];
    const unresolved = new Set<string>();
    let checked = 0;
    for (const file of tracked("e2e/*.ts")) {
      const source = parse(file);
      const expected = expectedTexts(source);
      const asserted = new Set<ts.Node>(expected.map(({ node }) => node));
      const own = literalsOf(source)
        .filter(({ node }) => !asserted.has(node))
        .map(({ text }) => text)
        .concat(fixtureData)
        .join("\n");
      // A run-time value inside composed copy must itself be a value the app or the spec has.
      const isValue = (value: string, depth: number): boolean =>
        !/\p{L}/u.test(value) ||
        app.literals.has(value.trim()) ||
        own.includes(value.trim()) ||
        (depth > 0 && isComposed(value.trim(), depth - 1));
      const isComposed = (text: string, depth: number): boolean =>
        app.patterns.some(({ longest, regex }) => {
          const match = text.includes(longest) ? regex.exec(text) : null;
          return !!match && match.slice(1).every((value) => isValue(value, depth));
        });
      for (const { absent, node } of expected) {
        if (absent) continue;
        checked++;
        const text = normalize(node.text).trim();
        if (own.includes(text) || app.text.includes(text) || isComposed(text, 1)) continue;
        const key = `${file.replace("e2e/", "")} › ${node.text}`;
        if (database.includes(node.text)) continue;
        if (key in UNRESOLVED) unresolved.add(key);
        else missing.push(key);
      }
    }
    expect(checked).toBeGreaterThan(2_000);
    expect(missing).toEqual([]);
    // An exception goes away with the expectation it was made for.
    expect(Object.keys(UNRESOLVED).filter((key) => !unresolved.has(key))).toEqual([]);
  }, 60_000);
});
