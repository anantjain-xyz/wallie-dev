/**
 * Simple Mustache-style template renderer.
 *
 * Supports:
 *   {{variable}}          — replaced with the variable value
 *   {{object.property}}   — dot-notation access
 *   {{#if variable}}...{{/if}}  — conditional blocks (truthy check); blocks nest
 *
 * Each `{{/if}}` closes the nearest open `{{#if}}`. A tag without a partner —
 * an `{{/if}}` with no open block, or an `{{#if}}` that is never closed — is
 * kept as literal text, and the text around it renders as if the tag were
 * plain text.
 *
 * The template is tokenized once and rendered in a single pass, so text
 * substituted from a variable is never parsed as template syntax.
 *
 * This is intentionally minimal. If full Liquid support is needed later,
 * swap this module for the `liquidjs` package.
 */

export type TemplateVariables = Record<string, unknown>;

const templateTag = /\{\{(?:#if\s+([a-zA-Z0-9_.-]+)|(\/if)|([a-zA-Z0-9_.-]+))\}\}/g;

type OpenToken = { kind: "open"; path: string; raw: string; close: number | null };

type TemplateToken =
  | { kind: "text"; text: string }
  | { kind: "variable"; path: string }
  | OpenToken
  | { kind: "close"; raw: string; matched: boolean };

function tokenize(template: string): TemplateToken[] {
  const tokens: TemplateToken[] = [];
  const openStack: OpenToken[] = [];
  let lastIndex = 0;

  for (const match of template.matchAll(templateTag)) {
    if (match.index > lastIndex) {
      tokens.push({ kind: "text", text: template.slice(lastIndex, match.index) });
    }
    lastIndex = match.index + match[0].length;

    const [raw, conditionPath, close, variablePath] = match;
    if (conditionPath !== undefined) {
      const open: OpenToken = { kind: "open", path: conditionPath, raw, close: null };
      openStack.push(open);
      tokens.push(open);
    } else if (close !== undefined) {
      const open = openStack.pop();
      if (open) open.close = tokens.length;
      tokens.push({ kind: "close", raw, matched: open !== undefined });
    } else if (variablePath !== undefined) {
      tokens.push({ kind: "variable", path: variablePath });
    }
  }

  if (lastIndex < template.length) {
    tokens.push({ kind: "text", text: template.slice(lastIndex) });
  }

  return tokens;
}

/** List syntactic references in source order without rendering the template. */
export function templateVariablePaths(template: string): string[] {
  return tokenize(template).flatMap((token) => {
    if (token.kind === "variable") return [token.path];
    if (token.kind === "open" && token.close !== null) return [token.path];
    return [];
  });
}

/**
 * Render a template string by replacing {{variable}} placeholders
 * with values from the provided variables map.
 */
export function renderTemplate(template: string, variables: TemplateVariables): string {
  const tokens = tokenize(template);
  let result = "";

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    switch (token.kind) {
      case "text":
        result += token.text;
        break;
      case "variable":
        result += formatValue(resolveVariable(token.path, variables));
        break;
      case "open":
        if (token.close === null) {
          result += token.raw;
        } else if (!isTruthy(resolveVariable(token.path, variables))) {
          // Skip the whole block; the loop increment steps past its close.
          index = token.close;
        }
        break;
      case "close":
        if (!token.matched) result += token.raw;
        break;
    }
  }

  return result;
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join("\n");
  return String(value);
}

/**
 * Resolve a dot-notation variable path against the variables map.
 */
function resolveVariable(path: string, variables: TemplateVariables): unknown {
  const parts = path.split(".");
  let current: unknown = variables;

  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    // An inherited property, such as `constructor`, is not a variable.
    if (typeof current !== "object" || !Object.hasOwn(current, part)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === "") return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}
