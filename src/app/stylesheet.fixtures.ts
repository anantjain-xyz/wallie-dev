import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";

import { compile } from "tailwindcss";
import ts from "typescript";

import { VISUAL_VIEWPORT_CSS } from "@/components/ui/viewport-coordinator";

/** The browser a stylesheet is evaluated in. Lengths are CSS pixels. */
export type Screen = {
  coarsePointer?: boolean;
  /** Inline size of each named container. */
  containers?: Record<string, number>;
  forcedColors?: boolean;
  height?: number;
  reducedMotion?: boolean;
  reducedTransparency?: boolean;
  safeArea?: { bottom: number; left: number; right: number; top: number };
  width: number;
};

export type State = "active" | "focus-visible" | "hover";

export type Rule = {
  /** The at-rules around the declarations, outermost first. */
  conditions: string[];
  declarations: { important: boolean; prop: string; value: string }[];
  layer: number;
  order: number;
  pseudo: string;
  selector: string;
  specificity: readonly [number, number, number];
};

type Block = { body: Block[]; head: string } | { prop: string; value: string };

const UNLAYERED = Number.MAX_SAFE_INTEGER;
const STATE_ATTRIBUTE = "data-css-state-";
const require = createRequire(import.meta.url);
export const sourceRoot = join(process.cwd(), "src");
const globalsPath = join(sourceRoot, "app/globals.css");

/** Splits at top-level separators, outside parentheses, brackets and strings. */
export function splitTopLevel(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === "\\") {
      current += character + (text[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (quote) quote = character === quote ? "" : quote;
    else if (character === '"' || character === "'") quote = character;
    else if (character === "(" || character === "[") depth += 1;
    else if (character === ")" || character === "]") depth -= 1;
    else if (depth === 0 && separator.test(character)) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function parseBlocks(css: string): Block[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let position = 0;

  function body(): Block[] {
    const blocks: Block[] = [];
    let start = position;
    let depth = 0;
    let quote = "";
    for (; position < source.length; position += 1) {
      const character = source[position]!;
      if (character === "\\") position += 1;
      else if (quote) quote = character === quote ? "" : quote;
      else if (character === '"' || character === "'") quote = character;
      else if (character === "(") depth += 1;
      else if (character === ")") depth -= 1;
      else if (depth === 0 && character === "{") {
        const head = source.slice(start, position).trim().replace(/\s+/g, " ");
        position += 1;
        blocks.push({ body: body(), head });
        start = position + 1;
      } else if (depth === 0 && (character === ";" || character === "}")) {
        const text = source.slice(start, position).trim();
        const colon = text.indexOf(":");
        if (text.startsWith("@")) blocks.push({ body: [], head: text });
        else if (colon > 0)
          blocks.push({ prop: text.slice(0, colon).trim(), value: text.slice(colon + 1).trim() });
        if (character === "}") return blocks;
        start = position + 1;
      }
    }
    return blocks;
  }

  return body();
}

type Specificity = readonly [number, number, number];

export function compareSpecificity(first: Specificity, second: Specificity): number {
  return first[0] - second[0] || first[1] - second[1] || first[2] - second[2];
}

function specificityOf(selector: string): Specificity {
  const total: [number, number, number] = [0, 0, 0];
  let rest = selector;
  const add = (other: Specificity) => other.forEach((value, index) => (total[index]! += value));
  while (rest) {
    const functional = rest.match(/^:(is|not|has|where|nth-[a-z-]+)\(/);
    if (functional) {
      let end = functional[0].length;
      for (let depth = 1; depth > 0; end += 1) {
        if (rest[end] === "\\") end += 1;
        else if (rest[end] === "(") depth += 1;
        else if (rest[end] === ")") depth -= 1;
      }
      const branches = splitTopLevel(rest.slice(functional[0].length, end - 1), /,/);
      if (functional[1]!.startsWith("nth")) add([0, 1, 0]);
      else if (functional[1] !== "where")
        add(branches.map(specificityOf).sort(compareSpecificity).at(-1) ?? [0, 0, 0]);
      rest = rest.slice(end);
      continue;
    }
    const token = rest.match(
      /^(?:(#(?:\\.|[\w-])+)|(\.(?:\\.|[\w-])+|\[(?:"[^"]*"|[^\]])*\]|:[\w-]+(?:\([^)]*\))?)|([a-zA-Z][\w-]*)|[\s>+~*&])/,
    );
    if (!token) throw new Error(`Cannot read selector: ${selector} at ${rest}`);
    if (token[1]) total[0] += 1;
    else if (token[2]) total[1] += 1;
    else if (token[3]) total[2] += 1;
    rest = rest.slice(token[0].length);
  }
  return total;
}

/** jsdom has no pointer or focus ring, so interaction states are matched as attributes. */
function matchable(selector: string): string {
  // Vendor pseudo-classes belong to the engine that defines them; none is modelled.
  return selector
    .replace(/(?<!\\):-[\w-]+/g, ":not(*)")
    .replace(
      /(?<!\\):(focus-visible|focus-within|focus|hover|active)(?![\w-])/g,
      (_, state: string) =>
        state === "focus-within"
          ? `:is([${STATE_ATTRIBUTE}focus-visible], :has([${STATE_ATTRIBUTE}focus-visible]))`
          : `[${STATE_ATTRIBUTE}${state === "focus" ? "focus-visible" : state}]`,
    );
}

/** Puts an element in exactly the given interaction states. */
export function setStates(element: Element, states: readonly State[]) {
  for (const state of ["active", "focus-visible", "hover"] as const)
    element.toggleAttribute(STATE_ATTRIBUTE + state, states.includes(state));
}

function flatten(css: string) {
  const rules: Rule[] = [];
  const layers: string[] = [];
  const initialValues = new Map<string, string>();
  const notInherited = new Set<string>();
  const layerOf = (name: string) => {
    if (!layers.includes(name)) layers.push(name);
    return layers.indexOf(name);
  };

  function visit(blocks: Block[], selectors: string[], conditions: string[], layer: number) {
    const declarations: Rule["declarations"] = [];
    for (const block of blocks) {
      if (!("prop" in block)) continue;
      const value = block.value.replace(/\s*!important$/, "");
      declarations.push({ important: value !== block.value, prop: block.prop, value });
    }
    if (declarations.length > 0)
      for (const selector of selectors) {
        const pseudo = selector.match(/(?<!\\)::[\w-]+(?:\([^)]*\))?$/)?.[0] ?? "";
        const element = pseudo ? selector.slice(0, -pseudo.length) || "*" : selector;
        rules.push({
          conditions,
          declarations,
          layer,
          order: rules.length,
          pseudo,
          selector: element,
          specificity: specificityOf(element),
        });
      }
    for (const block of blocks) {
      if ("prop" in block) continue;
      const { body, head } = block;
      if (/^@(?:-webkit-)?(?:keyframes|font-face|charset|import)/.test(head)) continue;
      if (head.startsWith("@property")) {
        const name = head.slice("@property".length).trim();
        for (const entry of body) {
          if (!("prop" in entry)) continue;
          if (entry.prop === "initial-value") initialValues.set(name, entry.value);
          if (entry.prop === "inherits" && entry.value === "false") notInherited.add(name);
        }
      } else if (head.startsWith("@layer")) {
        const names = head.slice("@layer".length).split(",");
        for (const name of names) layerOf(name.trim());
        visit(body, selectors, conditions, layerOf(names[0]!.trim()));
      } else if (head.startsWith("@")) visit(body, selectors, [...conditions, head], layer);
      else {
        const children = splitTopLevel(head, /,/);
        const parent =
          selectors.length === 1 && !/[\s>+~]/.test(selectors[0]!)
            ? selectors[0]!
            : `:is(${selectors.join(", ")})`;
        visit(
          body,
          selectors.length === 0
            ? children
            : children.map((child) =>
                child.includes("&") ? child.replaceAll("&", parent) : `${parent} ${child}`,
              ),
          conditions,
          layer,
        );
      }
    }
  }

  visit(parseBlocks(css), [], [], UNLAYERED);
  return { initialValues, notInherited, rules };
}

function mediaFeature(feature: string, screen: Screen): boolean {
  const between = feature.match(/^([\d.]+rem) (<=?) width (<=?) ([\d.]+rem)$/);
  if (between)
    return (
      mediaFeature(`width ${between[2] === "<" ? ">" : ">="} ${between[1]}`, screen) &&
      mediaFeature(`width ${between[3]} ${between[4]}`, screen)
    );
  const range = feature.match(/^(width|height) (>=|<=|<|>) ([\d.]+)(px|rem)$/);
  const bound = feature.match(/^(min|max)-(width|height): ([\d.]+)(px|rem)$/);
  if (range || bound) {
    const [, first, second, amount, unit] = (range ?? bound)!;
    const limit = Number(amount) * (unit === "rem" ? 16 : 1);
    const actual =
      (range ? first : second) === "width" ? screen.width : (screen.height ?? screen.width);
    if (range) {
      if (second === ">=") return actual >= limit;
      if (second === "<=") return actual <= limit;
      return second === "<" ? actual < limit : actual > limit;
    }
    return first === "min" ? actual >= limit : actual <= limit;
  }
  switch (feature) {
    case "pointer: coarse":
    case "any-pointer: coarse":
    case "hover: none":
      return screen.coarsePointer ?? false;
    case "pointer: fine":
    case "hover: hover":
      return !screen.coarsePointer;
    case "forced-colors: active":
      return screen.forcedColors ?? false;
    case "prefers-reduced-motion: reduce":
      return screen.reducedMotion ?? false;
    case "prefers-reduced-motion: no-preference":
      return !screen.reducedMotion;
    case "prefers-reduced-transparency: reduce":
      return screen.reducedTransparency ?? false;
    default:
      throw new Error(`Media feature is not modelled: ${feature}`);
  }
}

function mediaMatches(query: string, screen: Screen): boolean {
  return splitTopLevel(query, /,/).some((branch) => {
    if (branch === "print") return false;
    const negated = branch.startsWith("not ");
    const features = [...branch.matchAll(/\(([^()]+)\)/g)].map((match) =>
      match[1]!.replace(/\s*:\s*/, ": "),
    );
    if (features.length === 0) throw new Error(`Media query is not modelled: ${query}`);
    return features.every((feature) => mediaFeature(feature, screen)) !== negated;
  });
}

export function conditionApplies(condition: string, screen: Screen): boolean {
  const media = condition.match(/^@media (.+)$/)?.[1];
  if (media) return mediaMatches(media, screen);
  const container = condition.match(/^@container ([\w-]+) \(max-width: ([\d.]+)rem\)$/);
  if (container) {
    const width = screen.containers?.[container[1]!];
    return width !== undefined && width <= Number(container[2]) * 16;
  }
  // Tailwind's `@property` fallback targets engines without it; every other feature is assumed.
  if (condition.startsWith("@supports")) return !condition.includes("-webkit-hyphens");
  if (condition.startsWith("@container")) return false;
  throw new Error(`Condition is not modelled: ${condition}`);
}

/** A class the matched element must have, so most rules are ruled out without a selector match. */
function classKeyOf({ selector }: Rule): string | null {
  const first = selector.match(/^\.((?:\\.|[\w-])+)([\s\S]*)$/);
  return first && !/[\s>+~,]/.test(first[2]!) ? first[1]!.replace(/\\(.)/g, "$1") : null;
}

/** Compiles the app's stylesheet with Tailwind, plus the utilities named by `classNames`. */
export async function loadStylesheet(classNames: Iterable<string> = [], extraCss = "") {
  const compiler = await compile(readFileSync(globalsPath, "utf8"), {
    base: dirname(globalsPath),
    loadStylesheet: async (id) => {
      const path = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id);
      return { base: dirname(path), content: readFileSync(path, "utf8"), path };
    },
  });
  const { initialValues, notInherited, rules } = flatten(
    compiler.build([...classNames]) + VISUAL_VIEWPORT_CSS + extraCss,
  );
  const byProperty = new Map<string, Rule[]>();
  for (const rule of rules)
    for (const { prop } of rule.declarations)
      if (!byProperty.get(prop)?.includes(rule))
        byProperty.set(prop, [...(byProperty.get(prop) ?? []), rule]);

  const matching = new Map(
    rules.map((rule) => [rule, { classKey: classKeyOf(rule), selector: matchable(rule.selector) }]),
  );

  /** The winning value among `props` (a longhand and the shorthands that reset it). */
  function winner(
    element: Element,
    props: string | readonly string[],
    screen: Screen,
    pseudo = "",
  ): { prop: string; value: string } | null {
    const names = typeof props === "string" ? [props] : props;
    const candidates = new Set(names.flatMap((prop) => byProperty.get(prop) ?? []));
    let best: { important: boolean; prop: string; rule: Rule; value: string } | null = null;
    for (const rule of candidates) {
      if (rule.pseudo !== pseudo) continue;
      const { classKey, selector } = matching.get(rule)!;
      if (classKey && !element.classList.contains(classKey)) continue;
      if (!rule.conditions.every((condition) => conditionApplies(condition, screen))) continue;
      if (!element.matches(selector)) continue;
      for (const { important, prop, value } of rule.declarations) {
        if (!names.includes(prop)) continue;
        const rank = !best
          ? 1
          : Number(important) - Number(best.important) ||
            (important ? best.rule.layer - rule.layer : rule.layer - best.rule.layer) ||
            compareSpecificity(rule.specificity, best.rule.specificity) ||
            rule.order - best.rule.order ||
            1;
        if (rank > 0) best = { important, prop, rule, value };
      }
    }
    return best && { prop: best.prop, value: best.value };
  }

  /** Substitutes `var()` and the safe-area `env()` values an element sees. */
  function substitute(value: string, element: Element, screen: Screen): string {
    const start = value.search(/(?<![\w-])(?:var|env)\(/);
    if (start < 0) return value;
    let end = value.indexOf("(", start) + 1;
    for (let depth = 1; depth > 0; end += 1) {
      if (value[end] === "(") depth += 1;
      else if (value[end] === ")") depth -= 1;
    }
    const [name, ...fallback] = splitTopLevel(
      value.slice(value.indexOf("(", start) + 1, end - 1),
      /,/,
    );
    let replacement: string | undefined;
    if (value.startsWith("env", start)) {
      const side = name!.match(/^safe-area-inset-(top|right|bottom|left)$/)?.[1];
      if (!side) throw new Error(`Environment value is not modelled: ${name}`);
      replacement = `${screen.safeArea?.[side as "top"] ?? 0}px`;
    } else {
      for (let scope: Element | null = element; scope; scope = scope.parentElement) {
        const inline = scope instanceof HTMLElement ? scope.style.getPropertyValue(name!) : "";
        const declared = inline || winner(scope, name!, screen)?.value;
        if (declared) {
          replacement = substitute(declared, scope, screen);
          break;
        }
        if (notInherited.has(name!)) break;
      }
      replacement ??= initialValues.get(name!);
      if (replacement === undefined && value.slice(start, end).includes(","))
        replacement = substitute(fallback.join(", "), element, screen);
    }
    if (replacement === undefined) throw new Error(`Undefined custom property: ${name}`);
    return substitute(value.slice(0, start) + replacement + value.slice(end), element, screen);
  }

  /** The value a declaration leaves on the element, with custom properties substituted. */
  function value(
    element: Element,
    props: string | readonly string[],
    screen: Screen,
    pseudo = "",
  ): string | null {
    const found = winner(element, props, screen, pseudo);
    return found && substitute(found.value, element, screen);
  }

  return { rules, substitute, value, winner };
}

export type Stylesheet = Awaited<ReturnType<typeof loadStylesheet>>;

/** Evaluates a length to pixels. Percentages need `percentOf`; `em` needs `fontSize`. */
export function toPixels(
  expression: string,
  screen: Screen,
  relative: { fontSize?: number; percentOf?: number } = {},
): number {
  const tokens =
    expression.match(
      /(?:min|max|clamp|calc)?\(|\)|,|(?<=\s)[+-](?=\s)|[*/]|[+-]?[\d.]+[a-z%]*/gi,
    ) ?? [];
  if (tokens.join("").replace(/\s/g, "") !== expression.replace(/\s/g, ""))
    throw new Error(`Not a length: ${expression}`);
  let position = 0;

  function unit(token: string): number {
    const [, amount, suffix] = token.match(/^([+-]?[\d.]+)([a-z%]*)$/i) ?? [];
    if (amount === undefined) throw new Error(`Not a length: ${expression}`);
    const height = screen.height ?? screen.width;
    const factors: Record<string, number | undefined> = {
      "": 1,
      "%": relative.percentOf === undefined ? undefined : relative.percentOf / 100,
      dvh: height / 100,
      em: relative.fontSize,
      px: 1,
      rem: 16,
      svh: height / 100,
      vh: height / 100,
      vw: screen.width / 100,
    };
    const factor = factors[suffix!];
    if (factor === undefined) throw new Error(`Unit is not modelled: ${token}`);
    return Number(amount) * factor;
  }

  function primary(): number {
    const token = tokens[position]!;
    position += 1;
    if (!token.endsWith("(")) return unit(token);
    const values = [sum()];
    while (tokens[position] === ",") {
      position += 1;
      values.push(sum());
    }
    position += 1;
    const name = token.slice(0, -1).toLowerCase();
    if (name === "min") return Math.min(...values);
    if (name === "max") return Math.max(...values);
    if (name === "clamp") return Math.max(values[0]!, Math.min(values[1]!, values[2]!));
    return values[0]!;
  }

  function product(): number {
    let result = primary();
    while (tokens[position] === "*" || tokens[position] === "/") {
      const operator = tokens[position];
      position += 1;
      const operand = primary();
      result = operator === "*" ? result * operand : result / operand;
    }
    return result;
  }

  function sum(): number {
    let result = product();
    while (tokens[position] === "+" || tokens[position] === "-") {
      const sign = tokens[position] === "+" ? 1 : -1;
      position += 1;
      result += sign * product();
    }
    return result;
  }

  const result = sum();
  if (position !== tokens.length) throw new Error(`Not a length: ${expression}`);
  // Hide binary rounding, so that 243px - 56px is exactly 187px.
  return Math.round(result * 1e6) / 1e6;
}

/** Shipped files under `src` with one of the extensions, without tests, fixtures and `/dev`. */
export function sourceFiles(extension: RegExp): string[] {
  return readdirSync(sourceRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && extension.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !/\.(?:test|spec|fixtures)\.|\/src\/app\/dev\//.test(path))
    .sort();
}

export type JsxSite = {
  attributes: string[];
  /** The class lists `className` can produce, one per combination of its conditions. */
  classVariants: string[];
  /** The source of an attribute's value, or null when it is absent. */
  expression: (attribute: string) => string | null;
  file: string;
  line: number;
  /** The literal value of an attribute, or null when it is absent or computed. */
  literal: (attribute: string) => string | null;
  tag: string;
};

const MAX_VARIANTS = 32;

function product(lists: string[][]): string[] {
  return lists.reduce<string[]>(
    (all, list) =>
      [...new Set(all.flatMap((head) => list.map((tail) => `${head} ${tail}`.trim())))].slice(
        0,
        MAX_VARIANTS,
      ),
    [""],
  );
}

/** Every JSX element in the shipped files, or in the given ones. */
export function jsxSites(paths = sourceFiles(/\.tsx$/)): JsxSite[] {
  const sites: JsxSite[] = [];
  for (const path of paths) {
    const text = readFileSync(path, "utf8");
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const constants = new Map<string, ts.Expression>();
    const elements: (ts.JsxOpeningElement | ts.JsxSelfClosingElement)[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        constants.set(node.name.text, node.initializer);
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) elements.push(node);
      ts.forEachChild(node, visit);
    };
    visit(file);

    const variants = (node: ts.Node, depth = 0): string[] => {
      if (ts.isStringLiteralLike(node)) return [node.text];
      if (ts.isTemplateExpression(node))
        return product([
          [node.head.text],
          ...node.templateSpans.flatMap((span) => [
            variants(span.expression, depth),
            [span.literal.text],
          ]),
        ]);
      if (ts.isConditionalExpression(node))
        return [...variants(node.whenTrue, depth), ...variants(node.whenFalse, depth)];
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken)
          return ["", ...variants(node.right, depth)];
        return [...variants(node.left, depth), ...variants(node.right, depth)];
      }
      if (ts.isCallExpression(node))
        return product(node.arguments.map((argument) => variants(argument, depth)));
      if (ts.isArrayLiteralExpression(node))
        return product(node.elements.map((element) => variants(element, depth)));
      if (ts.isObjectLiteralExpression(node))
        return node.properties.flatMap((property) =>
          ts.isPropertyAssignment(property) ? variants(property.initializer, depth) : [""],
        );
      if (
        ts.isJsxExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isElementAccessExpression(node)
      )
        return node.expression ? variants(node.expression, depth) : [""];
      const constant = ts.isIdentifier(node) && depth < 3 ? constants.get(node.text) : undefined;
      return constant ? variants(constant, depth + 1) : [""];
    };

    for (const element of elements) {
      const attributes = element.attributes.properties.filter(ts.isJsxAttribute);
      const named = (name: string) =>
        attributes.find((attribute) => attribute.name.getText(file) === name)?.initializer;
      const className = named("className");
      sites.push({
        attributes: attributes.map((attribute) => attribute.name.getText(file)),
        classVariants: [...new Set(className ? variants(className) : [""])],
        expression: (name) => {
          const initializer = named(name);
          const value =
            initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
          return value?.getText(file) ?? null;
        },
        file: relative(sourceRoot, path),
        line: file.getLineAndCharacterOfPosition(element.getStart(file)).line + 1,
        literal: (name) => {
          const initializer = named(name);
          return initializer && ts.isStringLiteral(initializer) ? initializer.text : null;
        },
        tag: element.tagName.getText(file),
      });
    }
  }
  return sites;
}

export type NestedJsxSite = JsxSite & { parent: NestedJsxSite | null };

/** Every JSX element in the shipped files, each with the element it is written inside. */
export function nestedJsxSites(): NestedJsxSite[] {
  const files = new Map<string, JsxSite[]>();
  for (const site of jsxSites()) files.set(site.file, [...(files.get(site.file) ?? []), site]);
  return [...files].flatMap(([file, sites]) => {
    const text = readFileSync(join(sourceRoot, file), "utf8");
    const elements: NestedJsxSite[] = [];
    const visit = (node: ts.Node, parent: NestedJsxSite | null) => {
      if (ts.isJsxElement(node)) {
        const index = elements.length;
        visit(node.openingElement, parent);
        node.children.forEach((child) => visit(child, elements[index]!));
        return;
      }
      let inside = parent;
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const site = sites[elements.length];
        if (site?.tag !== node.tagName.getText()) throw new Error(`${file}: elements out of step`);
        inside = { ...site, parent };
        elements.push(inside);
      }
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), null);
    return elements;
  });
}
