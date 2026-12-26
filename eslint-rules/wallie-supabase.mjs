import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const transparentExpressionTypes = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/**
 * Switch from single-file scoped TS programs to a shared batch program once
 * more than this many distinct files under the same tsconfig check `.rpc`.
 * Keeps single-file / test / IDE runs fast (~2s) while keeping full-repo
 * `pnpm lint` to a single shared TypeScript program.
 */
const SCOPED_FILE_LIMIT = 3;

/** Cached per owning tsconfig.json so full-repo lint builds a shared TS Program at most once. */
const projectCache = new Map();

/**
 * Fast text prefilter for batch program roots: files that only make direct
 * `client.rpc(...)` calls never invoke TypeScript, so only files with a
 * potential non-direct `.rpc`, computed `["rpc"]`, or `{ rpc }` destructuring
 * need to be pre-seeded into the shared batch program. Any missed edge case
 * still falls back to `createScopedProgram` with zero blind spots.
 */
const POTENTIAL_UNBOUND_RPC_PATTERN =
  /(?:\.rpc\b(?!\s*(?:\?\.|<[^>\n]+>)?\s*\()|\[\s*["'`]rpc["'`]\s*\]|\{[^}\n]*\brpc\b)/;

function loadTsConfig(configPath) {
  const parsed = ts.readConfigFile(configPath, ts.sys.readFile);
  if (parsed.error) {
    throw new Error(
      `wallie-supabase/no-unbound-client-methods could not read ${configPath}: ${ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n")}`,
    );
  }
  const parsedCommandLine = ts.parseJsonConfigFileContent(
    parsed.config,
    ts.sys,
    path.dirname(configPath),
    { noEmit: true, incremental: false, types: [] },
    configPath,
  );
  const fileNames = parsedCommandLine.fileNames.map((file) => path.resolve(file));
  return {
    ambientDtsFiles: fileNames.filter((file) => file.endsWith(".d.ts")),
    fileNames,
    options: parsedCommandLine.options,
  };
}

function getProjectEntry(configPath) {
  const normalizedConfigPath = path.resolve(configPath);
  let entry = projectCache.get(normalizedConfigPath);
  if (!entry) {
    // Retain at most one active tsconfig program/source cache in memory at a time.
    projectCache.clear();
    const { ambientDtsFiles, fileNames, options } = loadTsConfig(normalizedConfigPath);
    entry = {
      ambientDtsFiles,
      batchChecker: undefined,
      batchProgram: undefined,
      checkedFiles: new Set(),
      fileNames,
      lastScopedChecker: undefined,
      lastScopedProgram: undefined,
      options,
      sourceFileCache: new Map(),
    };
    projectCache.set(normalizedConfigPath, entry);
  }
  return entry;
}

function isNodeModulesPath(filePath) {
  return filePath.replaceAll("\\", "/").includes("/node_modules/");
}

function readMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return undefined;
  }
}

function createCachedHost(options, sourceFileCache, override) {
  const host = ts.createCompilerHost(options, true);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => {
    const resolved = path.resolve(name);
    if (override && resolved === override.fileName) {
      return ts.createSourceFile(name, override.sourceText, languageVersion, true);
    }
    const immutable = isNodeModulesPath(resolved);
    if (!shouldCreateNewSourceFile) {
      const cached = sourceFileCache.get(resolved);
      if (cached && (immutable || cached.mtimeMs === readMtimeMs(resolved))) {
        return cached.sourceFile;
      }
    }
    const created = originalGetSourceFile(
      name,
      languageVersion,
      onError,
      shouldCreateNewSourceFile,
    );
    if (created && !shouldCreateNewSourceFile) {
      sourceFileCache.set(resolved, {
        mtimeMs: immutable ? undefined : readMtimeMs(resolved),
        sourceFile: created,
      });
    }
    return created;
  };
  return host;
}

function createScopedProgram(entry, resolvedFileName, sourceText) {
  const rootNames = entry.ambientDtsFiles.includes(resolvedFileName)
    ? entry.ambientDtsFiles
    : [resolvedFileName, ...entry.ambientDtsFiles];
  const host = createCachedHost(entry.options, entry.sourceFileCache, {
    fileName: resolvedFileName,
    sourceText,
  });
  return ts.createProgram({
    rootNames,
    options: entry.options,
    host,
    oldProgram: entry.batchProgram ?? entry.lastScopedProgram,
  });
}

function collectProjectRpcFiles(entry, resolvedFileName) {
  const rootSet = new Set(entry.ambientDtsFiles);
  for (const file of entry.fileNames) {
    try {
      const text = fs.readFileSync(file, "utf8");
      if (text.includes("rpc") && POTENTIAL_UNBOUND_RPC_PATTERN.test(text)) {
        rootSet.add(file);
      }
    } catch {
      // Ignore unreadable files; the active file is added explicitly below.
    }
  }
  rootSet.add(resolvedFileName);
  return [...rootSet];
}

function resolveLazyTypeServices(fileName, sourceText) {
  const resolvedFileName = path.resolve(fileName);
  const configPath = ts.findConfigFile(
    path.dirname(resolvedFileName),
    ts.sys.fileExists,
    "tsconfig.json",
  );
  if (!configPath) {
    throw new Error(
      "wallie-supabase/no-unbound-client-methods requires TypeScript type information.",
    );
  }
  const entry = getProjectEntry(configPath);
  entry.checkedFiles.add(resolvedFileName);

  if (entry.batchProgram) {
    const existingSourceFile = entry.batchProgram.getSourceFile(resolvedFileName);
    if (existingSourceFile && existingSourceFile.text === sourceText) {
      return {
        checker: entry.batchChecker,
        sourceFile: existingSourceFile,
      };
    }
    const scopedProgram = createScopedProgram(entry, resolvedFileName, sourceText);
    const scopedSourceFile = scopedProgram.getSourceFile(resolvedFileName);
    if (!scopedSourceFile) {
      throw new Error(
        "wallie-supabase/no-unbound-client-methods requires TypeScript type information.",
      );
    }
    return {
      checker: scopedProgram.getTypeChecker(),
      sourceFile: scopedSourceFile,
    };
  }

  if (entry.lastScopedProgram) {
    const existingSourceFile = entry.lastScopedProgram.getSourceFile(resolvedFileName);
    if (existingSourceFile && existingSourceFile.text === sourceText) {
      return {
        checker: entry.lastScopedChecker,
        sourceFile: existingSourceFile,
      };
    }
  }

  if (entry.checkedFiles.size > SCOPED_FILE_LIMIT) {
    const rootNames = collectProjectRpcFiles(entry, resolvedFileName);
    const host = createCachedHost(entry.options, entry.sourceFileCache);
    const batchProgram = ts.createProgram({
      rootNames,
      options: entry.options,
      host,
      oldProgram: entry.lastScopedProgram,
    });
    entry.batchProgram = batchProgram;
    entry.batchChecker = batchProgram.getTypeChecker();
    entry.lastScopedProgram = undefined;
    entry.lastScopedChecker = undefined;

    const existingSourceFile = batchProgram.getSourceFile(resolvedFileName);
    if (existingSourceFile && existingSourceFile.text === sourceText) {
      return {
        checker: entry.batchChecker,
        sourceFile: existingSourceFile,
      };
    }
    const scopedProgram = createScopedProgram(entry, resolvedFileName, sourceText);
    const scopedSourceFile = scopedProgram.getSourceFile(resolvedFileName);
    if (!scopedSourceFile) {
      throw new Error(
        "wallie-supabase/no-unbound-client-methods requires TypeScript type information.",
      );
    }
    return {
      checker: scopedProgram.getTypeChecker(),
      sourceFile: scopedSourceFile,
    };
  }

  const scopedProgram = createScopedProgram(entry, resolvedFileName, sourceText);
  const scopedSourceFile = scopedProgram.getSourceFile(resolvedFileName);
  if (!scopedSourceFile) {
    throw new Error(
      "wallie-supabase/no-unbound-client-methods requires TypeScript type information.",
    );
  }
  const scopedChecker = scopedProgram.getTypeChecker();
  entry.lastScopedProgram = scopedProgram;
  entry.lastScopedChecker = scopedChecker;
  return {
    checker: scopedChecker,
    sourceFile: scopedSourceFile,
  };
}

function matchesEstreeKind(tsNode, estreeType) {
  switch (estreeType) {
    case "Identifier":
      return ts.isIdentifier(tsNode);
    case "ObjectPattern":
      return ts.isObjectBindingPattern(tsNode) || ts.isObjectLiteralExpression(tsNode);
    case "TSAsExpression":
      return ts.isAsExpression(tsNode);
    case "TSSatisfiesExpression":
      return ts.isSatisfiesExpression(tsNode);
    case "TSNonNullExpression":
      return ts.isNonNullExpression(tsNode);
    case "TSTypeAssertion":
      return ts.isTypeAssertionExpression(tsNode);
    case "TSInstantiationExpression":
      return ts.isExpressionWithTypeArguments(tsNode);
    case "CallExpression":
      return ts.isCallExpression(tsNode);
    case "MemberExpression":
      return ts.isPropertyAccessExpression(tsNode) || ts.isElementAccessExpression(tsNode);
    case "ThisExpression":
      return tsNode.kind === ts.SyntaxKind.ThisKeyword;
    default:
      return ts.isExpression(tsNode);
  }
}

function matchesObjectPatternWithTypeAnnotation(tsNode, estreeNode, sourceFile, start) {
  if (estreeNode.type !== "ObjectPattern" || !estreeNode.typeAnnotation?.range) return false;
  return (
    ts.isObjectBindingPattern(tsNode) &&
    tsNode.getStart(sourceFile) === start &&
    tsNode.end <= estreeNode.typeAnnotation.range[0]
  );
}

function findTsNode(sourceFile, estreeNode) {
  const [start, end] = estreeNode.range ?? [];
  if (typeof start !== "number" || typeof end !== "number") return undefined;
  let fallback;
  let exact;
  function visit(node) {
    if (node.end < start || node.pos > end) return;
    const nodeStart = node.getStart(sourceFile);
    if (nodeStart === start && node.end === end) {
      if (!fallback) fallback = node;
      if (!exact && matchesEstreeKind(node, estreeNode.type)) {
        exact = node;
      }
    } else if (
      !exact &&
      matchesObjectPatternWithTypeAnnotation(node, estreeNode, sourceFile, start)
    ) {
      exact = node;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return exact ?? fallback;
}

function unwrapExpression(node) {
  let current = node;

  while (current && transparentExpressionTypes.has(current.type) && "expression" in current) {
    current = current.expression;
  }

  return current;
}

function outermostTransparentExpression(node) {
  let current = node;

  while (
    current.parent &&
    transparentExpressionTypes.has(current.parent.type) &&
    current.parent.expression === current
  ) {
    current = current.parent;
  }

  return current;
}

function staticPropertyName(node) {
  const property = node.type === "Property" ? node.key : node.property;

  if (!node.computed && property.type === "Identifier") {
    return property.name;
  }

  if (property.type === "Literal") {
    return property.value;
  }

  if (
    node.computed &&
    property.type === "TemplateLiteral" &&
    property.expressions.length === 0 &&
    property.quasis.length === 1
  ) {
    return property.quasis[0].value.cooked ?? property.quasis[0].value.raw;
  }

  return undefined;
}

function objectPatternSource(pattern) {
  const parent = pattern.parent;

  if (parent?.type === "VariableDeclarator" && parent.id === pattern && parent.init) {
    return parent.init;
  }

  if (parent?.type === "AssignmentExpression" && parent.left === pattern) {
    return parent.right;
  }

  return pattern;
}

function isDeclarationFromSupabaseJs(declaration) {
  const fileName = declaration.getSourceFile().fileName.replaceAll("\\", "/");
  return fileName.includes("/node_modules/@supabase/supabase-js/");
}

function typeHasSupabaseRpc(checker, type) {
  const rpc = checker.getPropertyOfType(type, "rpc");
  return rpc?.declarations?.some(isDeclarationFromSupabaseJs) ?? false;
}

function findVariableInScope(scope, name) {
  let current = scope;
  while (current) {
    const variable = current.set.get(name);
    if (variable) return variable;
    current = current.upper;
  }
  return undefined;
}

function isPlainObjectLiteral(node) {
  return (
    node?.type === "ObjectExpression" &&
    node.properties.every((property) => property.type === "Property" && !property.computed)
  );
}

function getPlainObjectProperty(objectExpr, propertyName) {
  if (!isPlainObjectLiteral(objectExpr)) return undefined;
  for (const property of objectExpr.properties) {
    if (staticPropertyName(property) === propertyName) {
      return property.value;
    }
  }
  return undefined;
}

function collectSingleReturnArgument(statement) {
  let found;
  let count = 0;

  function visit(node) {
    if (!node || count > 1) return;
    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassDeclaration":
      case "ClassExpression":
        return;
      case "ReturnStatement":
        count += 1;
        found = node.argument;
        return;
      case "BlockStatement":
        for (const child of node.body) visit(child);
        return;
      case "IfStatement":
        visit(node.consequent);
        visit(node.alternate);
        return;
      case "SwitchStatement":
        for (const switchCase of node.cases) {
          for (const child of switchCase.consequent) visit(child);
        }
        return;
      case "TryStatement":
        visit(node.block);
        visit(node.handler?.body);
        visit(node.finalizer);
        return;
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "LabeledStatement":
        visit(node.body);
        return;
      default:
        return;
    }
  }

  visit(statement);
  return count === 1 ? found : undefined;
}

function resolveUnannotatedReturnExpression(fnNode) {
  if (!fnNode || fnNode.returnType || fnNode.async || fnNode.generator) return undefined;
  if (fnNode.body.type !== "BlockStatement") return fnNode.body;
  return collectSingleReturnArgument(fnNode.body);
}

function resolvePlainObjectExpression(expr, sourceCode, depth = 0) {
  if (!expr || depth > 4) return undefined;

  if (isPlainObjectLiteral(expr)) {
    return expr;
  }

  if (expr.type === "Identifier") {
    const variable = findVariableInScope(sourceCode.getScope(expr), expr.name);
    if (!variable || variable.defs.length !== 1) return undefined;
    const def = variable.defs[0];
    if (
      def.type === "Variable" &&
      def.parent?.kind === "const" &&
      def.node.type === "VariableDeclarator" &&
      !def.node.id.typeAnnotation &&
      def.node.init
    ) {
      if (def.node.id.type === "Identifier") {
        return resolvePlainObjectExpression(def.node.init, sourceCode, depth + 1);
      }
      if (def.node.id.type === "ObjectPattern") {
        const property = def.node.id.properties.find(
          (candidate) =>
            candidate.type === "Property" &&
            !candidate.computed &&
            candidate.value.type === "Identifier" &&
            candidate.value.name === expr.name,
        );
        if (property) {
          const parentObj = resolvePlainObjectExpression(def.node.init, sourceCode, depth + 1);
          const propValue = getPlainObjectProperty(parentObj, staticPropertyName(property));
          return propValue
            ? resolvePlainObjectExpression(propValue, sourceCode, depth + 1)
            : undefined;
        }
      }
    }
    return undefined;
  }

  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    const parentObj = resolvePlainObjectExpression(expr.object, sourceCode, depth + 1);
    const propValue = getPlainObjectProperty(parentObj, expr.property.name);
    return propValue ? resolvePlainObjectExpression(propValue, sourceCode, depth + 1) : undefined;
  }

  if (expr.type === "CallExpression") {
    const callee = expr.callee;
    if (
      callee.type === "MemberExpression" &&
      !callee.computed &&
      callee.object.type === "Identifier" &&
      callee.object.name === "vi" &&
      callee.property.type === "Identifier" &&
      callee.property.name === "hoisted" &&
      expr.arguments.length === 1
    ) {
      const factory = expr.arguments[0];
      if (factory.type === "ArrowFunctionExpression" || factory.type === "FunctionExpression") {
        const returned = resolveUnannotatedReturnExpression(factory);
        return returned ? resolvePlainObjectExpression(returned, sourceCode, depth + 1) : undefined;
      }
      return undefined;
    }

    if (callee.type === "Identifier") {
      const variable = findVariableInScope(sourceCode.getScope(callee), callee.name);
      if (!variable || variable.defs.length !== 1) return undefined;
      const def = variable.defs[0];
      let fnNode;
      if (def.type === "FunctionName" && def.node.type === "FunctionDeclaration") {
        fnNode = def.node;
      } else if (
        def.type === "Variable" &&
        def.parent?.kind === "const" &&
        def.node.type === "VariableDeclarator" &&
        def.node.id.type === "Identifier" &&
        !def.node.id.typeAnnotation &&
        (def.node.init?.type === "ArrowFunctionExpression" ||
          def.node.init?.type === "FunctionExpression")
      ) {
        fnNode = def.node.init;
      }
      const returned = resolveUnannotatedReturnExpression(fnNode);
      return returned ? resolvePlainObjectExpression(returned, sourceCode, depth + 1) : undefined;
    }
  }

  return undefined;
}

function isLocallyDeclaredPlainObjectWithRpc(typeNode, sourceCode) {
  const objectExpr = resolvePlainObjectExpression(typeNode, sourceCode);
  return getPlainObjectProperty(objectExpr, "rpc") !== undefined;
}

function createNoUnboundSupabaseClientMethods(context) {
  const sourceCode = context.sourceCode;
  const services = sourceCode.parserServices;
  let resolvedServices;

  function getTypeServices() {
    if (resolvedServices) return resolvedServices;
    if (services?.program && services.esTreeNodeToTSNodeMap) {
      resolvedServices = {
        checker: services.program.getTypeChecker(),
        getTsNode: (estreeNode) => services.esTreeNodeToTSNodeMap.get(estreeNode),
      };
      return resolvedServices;
    }
    const lazy = resolveLazyTypeServices(context.filename, sourceCode.text);
    resolvedServices = {
      checker: lazy.checker,
      getTsNode: (estreeNode) => findTsNode(lazy.sourceFile, estreeNode),
    };
    return resolvedServices;
  }

  function hasSupabaseRpc(typeNode) {
    if (!typeNode) return false;
    if (isLocallyDeclaredPlainObjectWithRpc(typeNode, sourceCode)) {
      return false;
    }
    const { checker, getTsNode } = getTypeServices();
    let current = typeNode;

    while (current) {
      const tsNode = getTsNode(current);
      if (tsNode) {
        if (typeHasSupabaseRpc(checker, checker.getTypeAtLocation(tsNode))) {
          return true;
        }
      }

      if (!transparentExpressionTypes.has(current.type) || !("expression" in current)) {
        return false;
      }

      current = current.expression;
    }

    return false;
  }

  /**
   * `for ({ rpc } of clients)`: TypeScript types an assigned pattern by its
   * targets, so read the element type of the looped array instead.
   */
  function loopsOverSupabaseClients(pattern) {
    const loop = pattern.parent;
    if (loop?.type !== "ForOfStatement" || loop.left !== pattern) return false;
    const { checker, getTsNode } = getTypeServices();
    const tsNode = getTsNode(loop.right);
    const element = tsNode && checker.getTypeAtLocation(tsNode).getNumberIndexType();
    return element !== undefined && typeHasSupabaseRpc(checker, element);
  }

  function sameReceiver(left, right) {
    const unwrappedLeft = unwrapExpression(left);
    const unwrappedRight = unwrapExpression(right);

    if (!unwrappedLeft || !unwrappedRight) return false;

    if (unwrappedLeft.type === "ThisExpression" && unwrappedRight.type === "ThisExpression") {
      return true;
    }

    if (unwrappedLeft.type !== "Identifier" || unwrappedRight.type !== "Identifier") {
      return false;
    }

    const { checker, getTsNode } = getTypeServices();
    const leftTsNode = getTsNode(unwrappedLeft);
    const rightTsNode = getTsNode(unwrappedRight);
    if (!leftTsNode || !rightTsNode) return false;

    const leftSymbol = checker.getSymbolAtLocation(leftTsNode);
    const rightSymbol = checker.getSymbolAtLocation(rightTsNode);

    return leftSymbol !== undefined && leftSymbol === rightSymbol;
  }

  function isDirectCall(node) {
    const expression = outermostTransparentExpression(node);
    const parent = expression.parent;

    return parent?.type === "CallExpression" && parent.callee === expression;
  }

  function isBoundToSameReceiver(node) {
    const expression = outermostTransparentExpression(node);
    const parent = expression.parent;

    if (
      parent?.type !== "MemberExpression" ||
      parent.object !== expression ||
      staticPropertyName(parent) !== "bind"
    ) {
      return false;
    }

    const bindExpression = outermostTransparentExpression(parent);
    const bindCall = bindExpression.parent;

    return (
      bindCall?.type === "CallExpression" &&
      bindCall.callee === bindExpression &&
      sameReceiver(node.object, bindCall.arguments[0])
    );
  }

  function report(node) {
    context.report({
      messageId: "unbound",
      node,
    });
  }

  return {
    MemberExpression(node) {
      if (
        staticPropertyName(node) === "rpc" &&
        !isDirectCall(node) &&
        hasSupabaseRpc(node.object) &&
        !isBoundToSameReceiver(node)
      ) {
        report(node);
      }
    },
    Property(node) {
      if (
        node.parent.type === "ObjectPattern" &&
        staticPropertyName(node) === "rpc" &&
        (hasSupabaseRpc(objectPatternSource(node.parent)) || loopsOverSupabaseClients(node.parent))
      ) {
        report(node);
      }
    },
  };
}

/**
 * Methods that start a PostgREST request after `.from(...)`, or a Storage
 * request after `.storage.from(...)`. A `.from(...)` chain counts as a
 * Supabase request only when one of these follows it, so `Array.from(...)`
 * and `Buffer.from(...)` chains never match.
 */
const supabaseRequestMethodsAfterFrom = new Set([
  "copy",
  "createSignedUploadUrl",
  "createSignedUrl",
  "createSignedUrls",
  "delete",
  "download",
  "exists",
  "info",
  "insert",
  "list",
  "move",
  "remove",
  "select",
  "update",
  "upload",
  "uploadToSignedUrl",
  "upsert",
]);

/** Chained calls that send the lazy request by consuming its promise. */
const promiseConsumerMethods = new Set(["catch", "finally", "then"]);

const BEST_EFFORT_COMMENT_PATTERN = /^\s*best-effort:\s*\S/;

function memberCallName(node) {
  if (node?.type !== "CallExpression") return undefined;
  const callee = unwrapExpression(node.callee);
  if (callee?.type !== "MemberExpression") return undefined;
  return staticPropertyName(callee);
}

/** Method names of a member-call chain, from its root outward. */
function callChainMethodNames(node) {
  const names = [];
  let current = unwrapExpression(node);
  while (current?.type === "CallExpression") {
    const name = memberCallName(current);
    if (name === undefined) break;
    names.push(name);
    current = unwrapExpression(unwrapExpression(current.callee).object);
  }
  return names.reverse();
}

function classifySupabaseRequestChain(node) {
  const names = callChainMethodNames(node);
  const startsRequest = names.some(
    (name, index) =>
      name === "rpc" ||
      (name === "from" && supabaseRequestMethodsAfterFrom.has(names[index + 1] ?? "")),
  );
  if (!startsRequest) return "none";
  const consumed = names.some((name) => promiseConsumerMethods.has(name));
  // `.throwOnError()` turns failures into rejections; the builder stays lazy
  // until something awaits or consumes it.
  if (names.includes("throwOnError")) return consumed ? "handled" : "throws";
  // `.then()` sees the settled `{ error }`.
  if (names.includes("then")) return "handled";
  // `.catch()` and `.finally()` send the request but never see `{ error }`.
  return consumed ? "sent" : "request";
}

function isChainEnd(node) {
  const expression = outermostTransparentExpression(node);
  const parent = expression.parent;
  return !(parent?.type === "MemberExpression" && parent.object === expression);
}

function objectPatternChecksError(pattern) {
  return pattern.properties.some(
    (property) =>
      property.type === "RestElement" ||
      (property.type === "Property" && staticPropertyName(property) === "error"),
  );
}

function isPromiseAllCall(node) {
  if (node?.type !== "CallExpression") return false;
  const callee = unwrapExpression(node.callee);
  const receiver = callee?.type === "MemberExpression" ? unwrapExpression(callee.object) : null;
  return (
    receiver?.type === "Identifier" &&
    receiver.name === "Promise" &&
    staticPropertyName(callee) === "all"
  );
}

/** The binding pattern an awaited value is assigned to, if any. */
function assignmentPattern(awaited) {
  const consumer = awaited.parent;
  if (consumer?.type === "VariableDeclarator" && consumer.init === awaited) return consumer.id;
  if (consumer?.type === "AssignmentExpression" && consumer.right === awaited) {
    return consumer.left;
  }
  return undefined;
}

function createNoIgnoredQueryError(context) {
  const sourceCode = context.sourceCode;

  function hasBestEffortComment(statement) {
    return sourceCode
      .getCommentsBefore(statement)
      .some((comment) => BEST_EFFORT_COMMENT_PATTERN.test(comment.value));
  }

  function checkDiscarded(awaited, reportNode) {
    let consumer = awaited.parent;
    if (consumer?.type === "UnaryExpression" && consumer.operator === "void") {
      consumer = outermostTransparentExpression(consumer).parent;
    }
    if (consumer?.type !== "ExpressionStatement") return false;
    if (!hasBestEffortComment(consumer)) {
      context.report({ messageId: "discarded", node: reportNode });
    }
    return true;
  }

  /**
   * Checks how the settled `{ data, error }` result of an awaited request is
   * consumed. `awaited` is the outermost expression that evaluates to it.
   */
  function checkSettledResult(awaited, reportNode) {
    if (checkDiscarded(awaited, reportNode)) return;

    const pattern = assignmentPattern(awaited);
    if (pattern?.type === "ObjectPattern") {
      if (!objectPatternChecksError(pattern)) {
        context.report({ messageId: "unchecked", node: reportNode });
      }
      return;
    }

    const consumer = awaited.parent;
    if (
      consumer?.type === "MemberExpression" &&
      consumer.object === awaited &&
      staticPropertyName(consumer) !== "error"
    ) {
      context.report({ messageId: "unchecked", node: reportNode });
    }
  }

  /** `const [{ data: a }, { data: b }] = await Promise.all([qa, qb])`. */
  function checkPromiseAllElement(arrayExpression, element, reportNode) {
    const promiseAll = outermostTransparentExpression(arrayExpression).parent;
    if (!isPromiseAllCall(promiseAll) || promiseAll.arguments[0] !== arrayExpression) return;
    const awaitExpression = outermostTransparentExpression(promiseAll).parent;
    if (awaitExpression?.type !== "AwaitExpression") return;
    const awaited = outermostTransparentExpression(awaitExpression);
    if (checkDiscarded(awaited, reportNode)) return;

    const pattern = assignmentPattern(awaited);
    if (pattern?.type !== "ArrayPattern") return;
    if (pattern.elements.some((candidate) => candidate?.type === "RestElement")) return;
    const target = pattern.elements[arrayExpression.elements.indexOf(element)];
    if (target === null || target === undefined) {
      context.report({ messageId: "discarded", node: reportNode });
    } else if (target.type === "ObjectPattern" && !objectPatternChecksError(target)) {
      context.report({ messageId: "unchecked", node: reportNode });
    }
  }

  return {
    CallExpression(node) {
      if (!isChainEnd(node)) return;
      const kind = classifySupabaseRequestChain(node);
      if (kind !== "request" && kind !== "sent" && kind !== "throws") return;

      const expression = outermostTransparentExpression(node);
      const parent = expression.parent;
      const discardedUnawaited =
        parent?.type === "ExpressionStatement" ||
        (parent?.type === "UnaryExpression" && parent.operator === "void");

      if (kind === "throws") {
        if (discardedUnawaited) context.report({ messageId: "notAwaited", node });
        return;
      }

      if (parent?.type === "AwaitExpression") {
        checkSettledResult(outermostTransparentExpression(parent), node);
      } else if (discardedUnawaited) {
        // A `.catch()`/`.finally()` chain is sent, but its `{ error }` is dropped.
        if (kind === "sent") checkDiscarded(expression, node);
        else context.report({ messageId: "notAwaited", node });
      } else if (parent?.type === "ArrayExpression") {
        checkPromiseAllElement(parent, expression, node);
      }
    },
  };
}

const wallieSupabasePlugin = {
  rules: {
    "no-ignored-query-error": {
      create: createNoIgnoredQueryError,
      meta: {
        docs: {
          description: "Require awaited Supabase query, RPC, and Storage results to check `error`.",
        },
        messages: {
          discarded:
            "supabase-js resolves failures as `{ error }` instead of throwing, so discarding this result hides a failed request. Check `error`, chain `.throwOnError()`, or mark deliberate fire-and-forget work with a preceding `// best-effort: <reason>` comment.",
          notAwaited:
            "Supabase query builders are lazy: this request is never sent unless it is awaited. Await it and check `error`, or chain `.throwOnError()`.",
          unchecked:
            "supabase-js resolves failures as `{ error }` instead of throwing, so reading only `data` turns a failed request into an empty result. Destructure and check `error`, or chain `.throwOnError()`.",
        },
        schema: [],
        type: "problem",
      },
    },
    "no-unbound-client-methods": {
      create: createNoUnboundSupabaseClientMethods,
      meta: {
        docs: {
          description: "Require Supabase client methods to retain their client receiver.",
        },
        messages: {
          unbound:
            "Supabase client methods depend on their receiver. Call `client.rpc(...)` directly or use `client.rpc.bind(client)` before storing or passing it.",
        },
        schema: [],
        type: "problem",
      },
    },
  },
};

export default wallieSupabasePlugin;
