import { readdirSync, readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/** What the type check Next.js 16 generates for a route module accepts. */
const ALLOWED_EXPORTS = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "config",
  "dynamic",
  "dynamicParams",
  "fetchCache",
  "generateStaticParams",
  "instant",
  "maxDuration",
  "prefetch",
  "preferredRegion",
  "revalidate",
  "runtime",
  "unstable_dynamicStaleTime",
]);

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
  );
}

/** Names of the exports that exist at runtime; "*" for one this file cannot name. */
function runtimeExports(source: ts.SourceFile): string[] {
  return source.statements.flatMap((statement) => {
    if (ts.isExportAssignment(statement)) return ["default"];
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) return [];
      if (!statement.exportClause) return ["*"];
      if (ts.isNamespaceExport(statement.exportClause)) return [statement.exportClause.name.text];
      return statement.exportClause.elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => element.name.text);
    }
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    const has = (kind: ts.SyntaxKind) => modifiers.some((modifier) => modifier.kind === kind);
    if (!has(ts.SyntaxKind.ExportKeyword) || has(ts.SyntaxKind.DeclareKeyword)) return [];
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return [];
    if (has(ts.SyntaxKind.DefaultKeyword)) return ["default"];
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap(({ name }) => bindingNames(name));
    }
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      return [statement.name.text];
    }
    // An export this reader cannot classify must fail rather than pass unseen.
    return [`unclassified: ${statement.getText(source).slice(0, 40)}`];
  });
}

describe("App Router route modules", () => {
  // Fix: a58edccc (#1234)
  it("export only HTTP method handlers and route segment config at runtime", () => {
    const files = readdirSync("src/app", { encoding: "utf8", recursive: true })
      .filter((file) => /(^|[\\/])route\.[jt]sx?$/.test(file))
      .map((file) => `src/app/${file}`);
    const exportsByFile = files.map((file) => ({
      file,
      names: runtimeExports(
        ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true),
      ),
    }));

    expect(files.length).toBeGreaterThan(100);
    expect(
      exportsByFile.filter(({ names }) => !names.some((name) => /^[A-Z]+$/.test(name))),
    ).toEqual([]);
    expect(
      exportsByFile.flatMap(({ file, names }) =>
        names.filter((name) => !ALLOWED_EXPORTS.has(name)).map((name) => `${file}: ${name}`),
      ),
    ).toEqual([]);
  });
});
