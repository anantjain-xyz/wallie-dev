import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { compile } from "tailwindcss";

/** The screen a class list is evaluated on, and the nearest `@container`'s width, if there is one. */
export type Screen = { containerRem?: number; coarsePointer: boolean; widthRem: number };
export type Styles = Record<string, string>;

const stylesheetPath = join(process.cwd(), "src/app/globals.css");
const require = createRequire(import.meta.url);

/** Tailwind's cascade layers, weakest first. A rule outside every layer beats them all. */
const LAYERS = ["properties", "theme", "base", "components", "utilities"];

type CssNode = { body: CssNode[]; head: string } | { prop: string; value: string };

/** Parses Tailwind's generated CSS: declarations, nested rules and at-rules. */
function parseCss(css: string): CssNode[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let position = 0;

  function block(): CssNode[] {
    const nodes: CssNode[] = [];
    let start = position;
    let depth = 0;
    while (position < source.length) {
      const character = source[position];
      if (character === "\\") position += 1;
      else if (character === "(") depth += 1;
      else if (character === ")") depth -= 1;
      else if (depth === 0 && character === "{") {
        const head = source.slice(start, position).trim();
        position += 1;
        nodes.push({ body: block(), head });
        start = position + 1;
      } else if (depth === 0 && (character === ";" || character === "}")) {
        const text = source.slice(start, position).trim();
        const colon = text.indexOf(":");
        if (colon > 0 && !text.startsWith("@"))
          nodes.push({ prop: text.slice(0, colon).trim(), value: text.slice(colon + 1).trim() });
        if (character === "}") return nodes;
        start = position + 1;
      }
      position += 1;
    }
    return nodes;
  }

  return block();
}

/** Whether a media query applies; features these tests do not model never do. */
function mediaMatches(params: string, screen: Screen): boolean {
  const width = params.match(/^\(width (>=|<) ([\d.]+)rem\)$/);
  if (width) {
    const bound = Number(width[2]);
    return width[1] === ">=" ? screen.widthRem >= bound : screen.widthRem < bound;
  }
  if (params === "(pointer: coarse)") return screen.coarsePointer;
  return false;
}

/**
 * Compiles class lists with the app's real Tailwind stylesheet and resolves what they declare on
 * a given screen. Covers single-class rules: a later cascade layer wins, and within a layer the
 * later declaration does, which is how Tailwind orders its utilities.
 */
export async function createClassStyler() {
  const compiler = await compile(readFileSync(stylesheetPath, "utf8"), {
    base: dirname(stylesheetPath),
    loadStylesheet: async (id) => {
      const path = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id);
      return { base: dirname(path), content: readFileSync(path, "utf8"), path };
    },
  });

  return function styleOf(className: string, screen: Screen, pseudo: "" | "::after" = ""): Styles {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    const declared: { layer: number; prop: string; value: string }[] = [];

    function visit(nodes: CssNode[], target: string | null, layer: number) {
      for (const node of nodes) {
        if ("prop" in node) {
          if (target === pseudo) declared.push({ layer, prop: node.prop, value: node.value });
          continue;
        }
        const media = node.head.match(/^@media (.+)$/)?.[1];
        const container = node.head.match(/^@container (.+)$/)?.[1];
        const layerName = node.head.match(/^@layer (.+)$/)?.[1];
        if (layerName) {
          const nested = LAYERS.indexOf(layerName);
          if (nested < 0) throw new Error(`Unknown cascade layer ${layerName}`);
          visit(node.body, target, nested);
        } else if (media) {
          if (mediaMatches(media, screen)) visit(node.body, target, layer);
        } else if (container) {
          if (
            screen.containerRem !== undefined &&
            mediaMatches(container, { ...screen, widthRem: screen.containerRem })
          )
            visit(node.body, target, layer);
        } else if (target !== null) {
          if (/^&::?after$/.test(node.head)) visit(node.body, "::after", layer);
        } else if (/^\.(?:\\.|[\w-])+$/.test(node.head)) {
          if (classes.has(node.head.slice(1).replace(/\\(.)/g, "$1"))) visit(node.body, "", layer);
        }
      }
    }

    visit(parseCss(compiler.build([...classes])), null, LAYERS.length);
    const styles: Styles = {};
    for (const { prop, value } of declared.sort((a, b) => a.layer - b.layer)) styles[prop] = value;
    return styles;
  };
}

/** Resolves a compiled length in rem, following `calc(var(--spacing) * n)`. */
export function lengthInRem(value: string | undefined): number | null {
  const spacing = value?.match(/^calc\(var\(--spacing\) \* (-?[\d.]+)\)$/);
  if (spacing) return Number(spacing[1]) * 0.25;
  const rem = value?.match(/^(-?[\d.]+)rem$/);
  if (rem) return Number(rem[1]);
  return value === "0" || value === "0px" ? 0 : null;
}
