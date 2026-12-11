// Trusted-prompt lint: restricts where prompt text can be minted as trusted.
//
// `trustedPromptValue(source, value)` marks text as control instructions that
// bypass the untrusted-data boundary markers. This check requires that every
// call:
//   - names its source with a string literal, mapped in the config to the exact
//     modules allowed to mint that source;
//   - passes a value built only from string literals, substitution-free
//     templates, `const` bindings whose initializers satisfy the same rule,
//     and expressions explicitly allowlisted (with a reason) for that source
//     and module. Templates, conditionals (both branches), `+`, and
//     `[...].join(...)` over such parts are decomposed and checked piecewise.
//   - calls `trustedPromptValue` directly: aliasing it into a value,
//     re-exporting it, or reaching it through a namespace import fails.
//
// Config entries that no call site uses fail as stale, so the mapping stays
// exact. `--print` prints the call sites and their unresolved expressions.
import ts from "typescript";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { trustedPromptSourceConfig } from "./trusted-prompt-sources.config";
import { readProgram } from "./verify-privileged-imports";

export type TrustedPromptExpression = Readonly<{
  /** Whitespace-normalized expression text, as `--print` reports it. */
  expression: string;
  module: string;
  reason: string;
}>;

export type TrustedPromptSourceRule = Readonly<{
  modules: readonly string[];
  trustedExpressions?: readonly TrustedPromptExpression[];
}>;

export type TrustedPromptConfig = Readonly<{
  /** Module that declares `trustedPromptValue`. */
  promptSafetyModule: string;
  /**
   * Directories outside the tsconfig's program (such as `cloudflare`, which the
   * root tsconfig excludes) whose TypeScript files are added to it, so a
   * runtime with its own tsconfig cannot mint trusted prompts unchecked.
   */
  additionalProgramRoots?: readonly string[];
  sourceRoots: readonly string[];
  sources: Readonly<Partial<Record<string, TrustedPromptSourceRule>>>;
}>;

export type TrustedPromptDiagnosticCode =
  | "disallowed-module"
  | "indirect-reference"
  | "invalid-config"
  | "non-literal-source"
  | "stale-config-entry"
  | "unmapped-source"
  | "untrusted-value";

export type TrustedPromptDiagnostic = Readonly<{
  code: TrustedPromptDiagnosticCode;
  line?: number;
  message: string;
  module?: string;
  source?: string;
}>;

export type TrustedPromptCallSite = Readonly<{
  line: number;
  module: string;
  source: string | null;
  /** Normalized text of every value part that is not statically trusted. */
  unresolved: readonly string[];
}>;

type VerificationInput = Readonly<{
  config: TrustedPromptConfig;
  projectRoot?: string;
  tsconfigPath?: string;
}>;

const CONFIG_PATH = "scripts/trusted-prompt-sources.config.ts";
const FUNCTION_NAME = "trustedPromptValue";
const excludedProductionFilePattern = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function normalizePath(path: string) {
  return path.split("\\").join("/");
}

/** Collapses formatting so allowlisted expressions survive reformatting. */
export function normalizeExpressionText(text: string) {
  return text
    .replace(/\s+/g, " ")
    .replace(/([([{]) /g, "$1")
    .replace(/,? ([)\]}])/g, "$1")
    .trim();
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function lineOf(node: ts.Node) {
  const sourceFile = node.getSourceFile();
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

export function analyzeTrustedPrompts({
  config,
  projectRoot = process.cwd(),
  tsconfigPath = "tsconfig.json",
}: VerificationInput) {
  const absoluteRoot = resolve(projectRoot);
  const extraRootNames = (config.additionalProgramRoots ?? []).flatMap((root) =>
    ts.sys
      .readDirectory(resolve(absoluteRoot, root), [".ts", ".mts", ".tsx"], ["**/node_modules"])
      .filter((file) => !file.endsWith(".d.ts") && !excludedProductionFilePattern.test(file)),
  );
  const program = readProgram(
    isAbsolute(tsconfigPath) ? tsconfigPath : resolve(absoluteRoot, tsconfigPath),
    extraRootNames,
  );
  const checker = program.getTypeChecker();
  const diagnostics: TrustedPromptDiagnostic[] = [];
  const callSites: TrustedPromptCallSite[] = [];
  const modulePath = (sourceFile: ts.SourceFile) =>
    normalizePath(resolve(sourceFile.fileName).slice(absoluteRoot.length + 1));

  const promptSafety = program
    .getSourceFiles()
    .find((sourceFile) => modulePath(sourceFile) === config.promptSafetyModule);
  const declaration = promptSafety?.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === FUNCTION_NAME,
  );
  if (!promptSafety || !declaration) {
    return {
      callSites,
      diagnostics: [
        {
          code: "invalid-config" as const,
          message: `${config.promptSafetyModule} must declare function ${FUNCTION_NAME}.`,
        },
      ],
    };
  }

  const usedModules = new Set<string>();
  const usedExpressions = new Set<string>();
  const expressionKey = (source: string, module: string, expression: string) =>
    `${source}\0${module}\0${expression}`;

  // In `{ name }` the name resolves to the new property and in `export { name }`
  // to the export alias; both copy the local binding the name refers to.
  function referencedSymbol(node: ts.Node) {
    if (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node) {
      return checker.getShorthandAssignmentValueSymbol(node.parent);
    }
    if (ts.isExportSpecifier(node.parent) && !node.parent.parent.parent.moduleSpecifier) {
      return checker.getExportSpecifierLocalTargetSymbol(node.parent);
    }
    return checker.getSymbolAtLocation(node);
  }

  function resolvesToTrustedPromptValue(node: ts.Node) {
    let symbol = referencedSymbol(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations?.includes(declaration!) ?? false;
  }

  function constInitializer(identifier: ts.Identifier) {
    let symbol = checker.getSymbolAtLocation(identifier);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const variable = symbol?.valueDeclaration;
    if (
      !variable ||
      !ts.isVariableDeclaration(variable) ||
      !ts.isIdentifier(variable.name) ||
      !variable.initializer ||
      !ts.isVariableDeclarationList(variable.parent) ||
      !(variable.parent.flags & ts.NodeFlags.Const)
    ) {
      return null;
    }
    return { initializer: variable.initializer, variable };
  }

  // `const` stops rebinding, not mutation: `parts.push(untrusted)` changes what
  // `parts.join()` returns after the initializer was checked. An array binding
  // counts as static only when it is not exported and every reference to it in
  // its file only reads it: as the receiver of `.join(...)`, as a spread inside
  // an array literal, or through `.length` that is not assigned.
  function isUnmutatedArrayBinding(identifier: ts.Identifier) {
    const symbol = checker.getSymbolAtLocation(identifier);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) return false;
    const variable = symbol?.valueDeclaration;
    if (!symbol || !variable || !ts.isVariableDeclaration(variable)) return false;
    const statement = variable.parent?.parent;
    if (
      statement &&
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      return false;
    }
    let readOnly = true;
    const visit = (node: ts.Node): void => {
      if (!readOnly) return;
      if (ts.isIdentifier(node) && node !== variable.name && referencedSymbol(node) === symbol) {
        const parent = node.parent;
        const joinReceiver =
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node &&
          parent.name.text === "join" &&
          ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent;
        const spreadIntoArray =
          ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent);
        const lengthRead =
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node &&
          parent.name.text === "length" &&
          !(
            ts.isBinaryExpression(parent.parent) &&
            parent.parent.left === parent &&
            parent.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            parent.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          );
        if (!joinReceiver && !spreadIntoArray && !lengthRead) readOnly = false;
      }
      ts.forEachChild(node, visit);
    };
    visit(variable.getSourceFile());
    return readOnly;
  }

  function analyzeValue(
    root: ts.Expression,
    allowed: ReadonlyMap<string, string>,
  ): { leaves: ts.Expression[]; matched: string[] } {
    const leaves: ts.Expression[] = [];
    const matched: string[] = [];
    const visiting = new Set<ts.Node>();

    // Allowlist entries are approved for one module: following a const into
    // another file must not let that file's expressions inherit them.
    const callFile = root.getSourceFile();
    function allowedMatch(expression: ts.Expression) {
      if (expression.getSourceFile() !== callFile) return false;
      const key = allowed.get(normalizeExpressionText(expression.getText()));
      if (key === undefined) return false;
      matched.push(key);
      return true;
    }

    function followConst(expression: ts.Identifier, visit: (node: ts.Expression) => boolean) {
      const resolved = constInitializer(expression);
      if (!resolved || visiting.has(resolved.variable)) return false;
      visiting.add(resolved.variable);
      const ok = visit(resolved.initializer);
      visiting.delete(resolved.variable);
      return ok;
    }

    // Returns false when `expression` is not a statically known array.
    function visitArray(raw: ts.Expression): boolean {
      if (allowedMatch(raw)) return true;
      const expression = unwrap(raw);
      if (ts.isArrayLiteralExpression(expression)) {
        for (const element of expression.elements) {
          if (ts.isSpreadElement(element)) {
            if (!visitArray(element.expression)) leaves.push(element.expression);
          } else {
            visitString(element);
          }
        }
        return true;
      }
      if (ts.isConditionalExpression(expression)) {
        if (!visitArray(expression.whenTrue)) leaves.push(expression.whenTrue);
        if (!visitArray(expression.whenFalse)) leaves.push(expression.whenFalse);
        return true;
      }
      if (ts.isIdentifier(expression)) {
        return isUnmutatedArrayBinding(expression) && followConst(expression, visitArray);
      }
      return false;
    }

    function visitString(raw: ts.Expression): void {
      if (allowedMatch(raw)) return;
      const expression = unwrap(raw);
      if (
        ts.isStringLiteral(expression) ||
        ts.isNoSubstitutionTemplateLiteral(expression) ||
        ts.isNumericLiteral(expression)
      ) {
        return;
      }
      if (ts.isTemplateExpression(expression)) {
        for (const span of expression.templateSpans) visitString(span.expression);
        return;
      }
      if (ts.isConditionalExpression(expression)) {
        visitString(expression.whenTrue);
        visitString(expression.whenFalse);
        return;
      }
      if (
        ts.isBinaryExpression(expression) &&
        expression.operatorToken.kind === ts.SyntaxKind.PlusToken
      ) {
        visitString(expression.left);
        visitString(expression.right);
        return;
      }
      if (
        ts.isCallExpression(expression) &&
        ts.isPropertyAccessExpression(expression.expression) &&
        expression.expression.name.text === "join" &&
        expression.arguments.length <= 1 &&
        expression.arguments.every((argument) => !ts.isSpreadElement(argument))
      ) {
        const before = leaves.length;
        if (visitArray(expression.expression.expression)) {
          for (const argument of expression.arguments) visitString(argument);
          return;
        }
        leaves.length = before;
      }
      if (
        ts.isIdentifier(expression) &&
        followConst(expression, (node) => (visitString(node), true))
      )
        return;
      leaves.push(raw);
    }

    visitString(root);
    return { leaves, matched };
  }

  function checkCall(call: ts.CallExpression, module: string) {
    const line = lineOf(call);
    const [sourceArgument, valueArgument] = call.arguments;
    if (
      call.arguments.length !== 2 ||
      call.arguments.some((argument) => ts.isSpreadElement(argument)) ||
      !sourceArgument ||
      !valueArgument
    ) {
      diagnostics.push({
        code: "non-literal-source",
        line,
        message: `${module}:${line} must call ${FUNCTION_NAME}(source, value) with exactly two plain arguments.`,
        module,
      });
      return;
    }
    const sourceNode = unwrap(sourceArgument);
    if (!ts.isStringLiteral(sourceNode) && !ts.isNoSubstitutionTemplateLiteral(sourceNode)) {
      diagnostics.push({
        code: "non-literal-source",
        line,
        message: `${module}:${line} passes a computed source to ${FUNCTION_NAME}. Name the trusted source with a string literal so ${CONFIG_PATH} can map it.`,
        module,
      });
      callSites.push({ line, module, source: null, unresolved: [] });
      return;
    }
    const source = sourceNode.text;
    const rule = Object.hasOwn(config.sources, source) ? config.sources[source] : undefined;
    const allowed = new Map<string, string>();
    for (const entry of rule?.trustedExpressions ?? []) {
      if (entry.module !== module) continue;
      allowed.set(entry.expression, expressionKey(source, module, entry.expression));
    }
    const { leaves, matched } = analyzeValue(valueArgument, allowed);
    callSites.push({
      line,
      module,
      source,
      unresolved: leaves.map((leaf) => normalizeExpressionText(leaf.getText())),
    });

    if (!rule) {
      diagnostics.push({
        code: "unmapped-source",
        line,
        message: `${module}:${line} mints trusted prompt source "${source}", which ${CONFIG_PATH} does not map. Classify external or user data with untrustedPromptValue(); add a reviewed sources entry only for Wallie-controlled text.`,
        module,
        source,
      });
      return;
    }
    if (!rule.modules.includes(module)) {
      diagnostics.push({
        code: "disallowed-module",
        line,
        message: `${module}:${line} may not mint trusted prompt source "${source}". Allowed module(s): ${rule.modules.join(", ")}. Add this module to the source in ${CONFIG_PATH} only after review.`,
        module,
        source,
      });
    } else {
      usedModules.add(`${source}\0${module}`);
    }
    for (const key of matched) usedExpressions.add(key);
    for (const leaf of leaves) {
      const text = normalizeExpressionText(leaf.getText());
      const leafModule = modulePath(leaf.getSourceFile());
      const location = `${leafModule}:${lineOf(leaf)}`;
      diagnostics.push({
        code: "untrusted-value",
        line,
        message: `${module}:${line} marks \`${text}\` (${location}) as trusted prompt source "${source}". A trusted value may only use string literals, substitution-free templates, const bindings with such initializers, or an expression allowlisted for this source and module. Wrap session, feedback, repository, CI, or reviewer data with untrustedPromptValue(); if it is genuinely Wallie-controlled, add a reviewed trustedExpressions entry with a reason in ${CONFIG_PATH}.`,
        module,
        source,
      });
    }
  }

  for (const sourceFile of program.getSourceFiles()) {
    const filePath = modulePath(sourceFile);
    if (
      sourceFile.isDeclarationFile ||
      filePath.startsWith("..") ||
      !config.sourceRoots.some((root) => filePath.startsWith(`${root}/`)) ||
      excludedProductionFilePattern.test(filePath)
    ) {
      continue;
    }
    // Syntax alone cannot find every call: `ns["trustedPromptValue"](...)`
    // reaches it through element access. Every other route to the constructor
    // is rejected below (non-call references, namespace imports, star and
    // namespace re-exports, dynamic imports), so only a module that imports
    // the prompt-safety module directly can call it. In those modules every
    // call whose resolved signature is the trusted constructor is checked,
    // however its callee is spelled. Resolving every call in every module
    // would cost about a minute.
    const importsPromptSafety = sourceFile.statements.some(
      (statement) =>
        (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
        statement.moduleSpecifier !== undefined &&
        checker.getSymbolAtLocation(statement.moduleSpecifier)?.valueDeclaration === promptSafety,
    );
    const checkedCalls = new Set<ts.CallExpression>();
    const checkOnce = (call: ts.CallExpression) => {
      if (checkedCalls.has(call)) return;
      checkedCalls.add(call);
      checkCall(call, filePath);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [specifier] = node.arguments;
        const line = lineOf(node);
        if (!specifier || !ts.isStringLiteralLike(specifier)) {
          diagnostics.push({
            code: "indirect-reference",
            line,
            message: `${filePath}:${line} uses a dynamic import() with a computed specifier. Use a string literal so every route to ${FUNCTION_NAME} can be checked.`,
            module: filePath,
          });
        } else if (checker.getSymbolAtLocation(specifier)?.valueDeclaration === promptSafety) {
          diagnostics.push({
            code: "indirect-reference",
            line,
            message: `${filePath}:${line} imports ${config.promptSafetyModule} dynamically. Import ${FUNCTION_NAME} by name with a static import so every trusted prompt call can be checked.`,
            module: filePath,
          });
        }
      }
      if (
        importsPromptSafety &&
        ts.isCallExpression(node) &&
        checker.getResolvedSignature(node)?.declaration === declaration
      ) {
        checkOnce(node);
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        const target = checker.getSymbolAtLocation(node.moduleSpecifier);
        const targetFile = target?.valueDeclaration;
        const reachesPromptSafety =
          targetFile && ts.isSourceFile(targetFile) && targetFile === promptSafety;
        const namespaceImport =
          ts.isImportDeclaration(node) &&
          node.importClause?.namedBindings &&
          ts.isNamespaceImport(node.importClause.namedBindings);
        const starExport =
          ts.isExportDeclaration(node) &&
          (!node.exportClause || ts.isNamespaceExport(node.exportClause));
        if (reachesPromptSafety && (namespaceImport || starExport)) {
          const line = lineOf(node);
          diagnostics.push({
            code: "indirect-reference",
            line,
            message: `${filePath}:${line} uses a namespace import or star or namespace re-export of ${config.promptSafetyModule}. Import ${FUNCTION_NAME} by name so every trusted prompt call can be checked.`,
            module: filePath,
          });
        }
      }
      // Outside a module that imports prompt-safety directly, the constructor
      // can only be named by its own name: any module that re-exports or
      // aliases it is itself flagged. Skipping other identifiers there keeps
      // symbol resolution off the bulk of the codebase.
      if (
        ts.isIdentifier(node) &&
        (importsPromptSafety || node.text === FUNCTION_NAME) &&
        resolvesToTrustedPromptValue(node)
      ) {
        const parent = node.parent;
        const isDeclarationName = parent === declaration;
        const isImportBinding = ts.isImportSpecifier(parent);
        const isDirectCallee = ts.isCallExpression(parent) && parent.expression === node;
        const isNamespaceCallee =
          ts.isPropertyAccessExpression(parent) &&
          parent.name === node &&
          ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent;
        if (isDirectCallee) {
          checkOnce(parent);
        } else if (isNamespaceCallee) {
          checkOnce(parent.parent as ts.CallExpression);
        } else if (!isDeclarationName && !isImportBinding) {
          const line = lineOf(node);
          diagnostics.push({
            code: "indirect-reference",
            line,
            message: `${filePath}:${line} references ${FUNCTION_NAME} without calling it directly. Aliasing, passing, or re-exporting it hides trusted prompt sources from ${CONFIG_PATH}.`,
            module: filePath,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  for (const [source, rule] of Object.entries(config.sources)) {
    if (!rule) continue;
    const modules = new Set<string>();
    for (const listed of rule.modules) {
      if (modules.has(listed)) {
        diagnostics.push({
          code: "invalid-config",
          message: `Source "${source}" lists module "${listed}" more than once.`,
          module: listed,
          source,
        });
      }
      modules.add(listed);
      if (!usedModules.has(`${source}\0${listed}`)) {
        diagnostics.push({
          code: "stale-config-entry",
          message: `Stale entry: "${listed}" no longer mints trusted prompt source "${source}". Remove it from ${CONFIG_PATH}.`,
          module: listed,
          source,
        });
      }
    }
    for (const entry of rule.trustedExpressions ?? []) {
      if (!entry.reason.trim()) {
        diagnostics.push({
          code: "invalid-config",
          message: `Trusted expression \`${entry.expression}\` for "${source}" in ${entry.module} needs a reason.`,
          module: entry.module,
          source,
        });
      }
      if (!usedExpressions.has(expressionKey(source, entry.module, entry.expression))) {
        diagnostics.push({
          code: "stale-config-entry",
          message: `Stale entry: trusted expression \`${entry.expression}\` for "${source}" in ${entry.module} is no longer used. Remove it from ${CONFIG_PATH}.`,
          module: entry.module,
          source,
        });
      }
    }
  }

  callSites.sort((a, b) => a.module.localeCompare(b.module) || a.line - b.line);
  return { callSites, diagnostics };
}

export function verifyTrustedPrompts(input: VerificationInput): TrustedPromptDiagnostic[] {
  return analyzeTrustedPrompts(input).diagnostics;
}

export function formatTrustedPromptDiagnostics(diagnostics: readonly TrustedPromptDiagnostic[]) {
  return diagnostics.map((diagnostic) => `[${diagnostic.code}] ${diagnostic.message}`).join("\n");
}

export function runTrustedPromptCheck(
  projectRoot = process.cwd(),
  tsconfigPath = "tsconfig.json",
  args: readonly string[] = [],
) {
  const { callSites, diagnostics } = analyzeTrustedPrompts({
    config: trustedPromptSourceConfig,
    projectRoot,
    tsconfigPath,
  });
  if (args.includes("--print")) {
    console.log(JSON.stringify(callSites, null, 2));
    return 0;
  }
  if (diagnostics.length === 0) {
    console.log(`Trusted prompt sources: PASS (${callSites.length} call sites)`);
    return 0;
  }
  console.error(formatTrustedPromptDiagnostics(diagnostics));
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = runTrustedPromptCheck(process.cwd(), "tsconfig.json", process.argv.slice(2));
}
