import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { SANDBOX_PROVIDER_IDS } from "@/lib/sandbox/types";
import { parseSource, walkSource } from "@/lib/verification/e2e-spec-source.fixtures";

/** Modules whose exported async functions all load a provider adapter on first use. */
const LAZY_MODULES: Record<string, string> = {
  "@/lib/sandbox": "src/lib/sandbox/index.ts",
  "@/lib/sandbox/provider-contract": "src/lib/sandbox/provider-contract.ts",
};

function exportedAsyncFunctions(file: string) {
  return parseSource(file).statements.flatMap((statement) => {
    if (!ts.isFunctionDeclaration(statement) || !statement.name) return [];
    const modifiers = statement.modifiers?.map(({ kind }) => kind) ?? [];
    return modifiers.includes(ts.SyntaxKind.ExportKeyword) &&
      modifiers.includes(ts.SyntaxKind.AsyncKeyword)
      ? [statement.name.text]
      : [];
  });
}

/** Modules a file loads while it is being collected, with the names it takes from each. */
function staticImports(source: ts.SourceFile) {
  return source.statements.filter(ts.isImportDeclaration).flatMap((statement) => {
    const clause = statement.importClause;
    if (clause?.isTypeOnly) return [];
    const named = clause?.namedBindings;
    const elements = named && ts.isNamedImports(named) ? [...named.elements] : [];
    const values = elements.filter((element) => !element.isTypeOnly);
    if (elements.length > 0 && values.length === 0 && !clause?.name) return [];
    return {
      module: (statement.moduleSpecifier as ts.StringLiteral).text,
      names: values.map((element) => (element.propertyName ?? element.name).text),
    };
  });
}

function textMentions(source: ts.SourceFile) {
  const strings = new Set<string>();
  const identifiers = new Set<string>();
  const mocked = new Set<string>();
  walkSource(source, (node) => {
    if (ts.isStringLiteral(node)) strings.add(node.text);
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    if (ts.isCallExpression(node) && node.expression.getText() === "vi.mock") {
      const [target] = node.arguments;
      if (target && ts.isStringLiteral(target)) mocked.add(target.text);
    }
  });
  return { identifiers, mocked, strings };
}

describe("Cloudflare runtime tests", () => {
  // Fix: 18b6bb55 (#1174)
  it("every workerd test file that calls a lazy sandbox loader imports each adapter it can reach during collection", () => {
    const files = execFileSync("git", ["ls-files", "cloudflare/tests/*.test.ts"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    const loaders = Object.fromEntries(
      Object.entries(LAZY_MODULES).map(([id, file]) => [id, exportedAsyncFunctions(file)]),
    );
    expect(loaders["@/lib/sandbox"]).toContain("createSessionSandbox");
    expect(loaders["@/lib/sandbox/provider-contract"]).toContain("loadSandboxProviderDriver");
    const missing: string[] = [];
    let checked = 0;
    for (const file of files) {
      const source = parseSource(file);
      const imports = staticImports(source);
      const { identifiers, mocked, strings } = textMentions(source);
      const lazy = imports.some(
        ({ module, names }) =>
          !mocked.has(module) && names.some((name) => loaders[module]?.includes(name)),
      );
      if (!lazy) continue;
      checked++;
      const loaded = new Set(imports.map(({ module }) => module));
      for (const { module } of imports) {
        const helper = path.join(path.dirname(file), `${module}.ts`);
        if (!module.startsWith(".") || !existsSync(helper)) continue;
        for (const nested of staticImports(parseSource(helper))) loaded.add(nested.module);
      }
      const named = SANDBOX_PROVIDER_IDS.filter((provider) => strings.has(provider));
      // A file that names no provider, or takes the whole list, can reach every adapter.
      const reachable =
        identifiers.has("SANDBOX_PROVIDER_IDS") || named.length === 0
          ? SANDBOX_PROVIDER_IDS
          : named;
      for (const provider of reachable) {
        if (!loaded.has(`@/lib/sandbox/${provider}`)) missing.push(`${file}: ${provider}`);
      }
    }
    expect(checked).toBeGreaterThan(2);
    expect(missing).toEqual([]);
  });
});
