import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");

/** Every function that claims queued jobs or runs one, by the module that exports it. */
const JOB_RUNNERS: Record<string, string[]> = {
  "src/lib/factory-workflows/join-worker-runtime.ts": ["processFactoryWorkflowJoinJob"],
  "src/lib/pipeline/processor.ts": ["processPipelineJob"],
  "src/worker/loop.ts": ["claimNextJob", "runClaimedJob"],
  "src/worker/scheduler.ts": ["createScheduler"],
};

/** A runtime import; `names` is null when it takes the whole module (namespace, dynamic, `export *`). */
type Import = { target: string; names: string[] | null };
type Module = { imports: Import[]; claimsJobs: boolean };

function resolve(specifier: string, importer: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join("src", specifier.slice(2))
    : specifier.startsWith(".")
      ? path.join(path.dirname(importer), specifier)
      : null;
  // Packages, styles and data cannot run a Wallie job.
  if (base === null || /\.(css|json|svg|png)$/.test(base)) return null;
  for (const suffix of ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts", "/index.tsx"]) {
    const file = base + suffix;
    if (/\.[cm]?[jt]sx?$/.test(file) && existsSync(path.join(ROOT, file))) return file;
  }
  throw new Error(`Cannot resolve ${specifier} from ${importer}`);
}

function parse(file: string): Module {
  const text = readFileSync(path.join(ROOT, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const current: Module = { imports: [], claimsJobs: false };
  const add = (specifier: ts.Expression, names: string[] | null) => {
    if (!ts.isStringLiteralLike(specifier)) {
      throw new Error(`${file} imports a computed module name; this scan cannot follow it`);
    }
    const target = resolve(specifier.text, file);
    if (target) current.imports.push({ target, names });
  };
  const runtimeNames = (elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]) =>
    elements
      .filter((element) => !element.isTypeOnly)
      .map((element) => (element.propertyName ?? element.name).text);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause) add(node.moduleSpecifier, []);
      else if (clause.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) add(node.moduleSpecifier, null);
        else {
          const names = bindings ? runtimeNames(bindings.elements) : [];
          if (clause.name) names.push("default");
          if (names.length > 0 || bindings?.elements.length === 0) add(node.moduleSpecifier, names);
        }
      }
      return;
    }
    if (ts.isExportDeclaration(node)) {
      if (!node.moduleSpecifier || node.isTypeOnly) return;
      const clause = node.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        const names = runtimeNames(clause.elements);
        if (names.length > 0) add(node.moduleSpecifier, names);
      } else add(node.moduleSpecifier, null);
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]!, null);
    }
    if (ts.isStringLiteralLike(node) && node.text === "claim_next_agent_job") {
      current.claimsJobs = true;
    }
    ts.forEachChild(node, visit);
  };
  // Only these two can sit below the top level; skipping other function bodies keeps the walk fast.
  if (/import\(|claim_next_agent_job/.test(text)) visit(source);
  else
    source.statements.forEach((statement) => {
      if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) visit(statement);
    });
  return current;
}

const parsed = new Map<string, Module>();
function load(file: string): Module {
  let current = parsed.get(file);
  if (!current) parsed.set(file, (current = parse(file)));
  return current;
}

/** Import chains from the entry points to code that can claim or run a queued job. */
function chainsToJobRunners(entries: string[]): string[] {
  const cameFrom = new Map<string, string | null>(entries.map((entry) => [entry, null]));
  const chain = (file: string): string => {
    const importer = cameFrom.get(file);
    return importer ? `${chain(importer)} -> ${file}` : file;
  };
  const found: string[] = [];
  for (const file of cameFrom.keys()) {
    const { claimsJobs, imports } = load(file);
    if (claimsJobs) found.push(`${chain(file)} claims jobs`);
    for (const { names, target } of imports) {
      const runners = JOB_RUNNERS[target] ?? [];
      const used = names === null ? runners : names.filter((name) => runners.includes(name));
      if (used.length > 0) found.push(`${chain(file)} -> ${target} (${used.join(", ")})`);
      if (!cameFrom.has(target)) cameFrom.set(target, file);
    }
  }
  return found;
}

describe("stage execution stays in the worker", () => {
  // Fix: 575740cd (#168)
  it("no route handler, page or server action can reach code that claims or runs a queued job", () => {
    const entries = [
      ...readdirSync(path.join(ROOT, "src")),
      ...readdirSync(path.join(ROOT, "src/app"), { encoding: "utf8", recursive: true }).map(
        (file) => path.join("app", file),
      ),
    ]
      .filter((file) => /\.tsx?$/.test(file) && !/\.(test|d)\.tsx?$/.test(file))
      .map((file) => path.join("src", file));
    expect(entries.filter((file) => file.endsWith("/route.ts")).length).toBeGreaterThan(0);
    // The list of runners is current, and the walk does find them from the worker's entry point.
    for (const [file, names] of Object.entries(JOB_RUNNERS)) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      for (const name of names)
        expect(text).toMatch(new RegExp(`export (async )?function ${name}\\b`));
    }
    const fromWorker = chainsToJobRunners(["src/worker/index.ts"]).join("\n");
    for (const name of Object.values(JOB_RUNNERS).flat()) expect(fromWorker).toContain(name);

    expect(chainsToJobRunners(entries)).toEqual([]);
  }, 60_000);
});
