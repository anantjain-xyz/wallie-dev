import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import { createClassStyler } from "./compiled-classes.fixtures";
import { resolveStatusDefinition, Status, STATUS_VALUES, type StatusValue } from "./status";

const TONES = ["attention", "progress", "success", "warning", "danger", "neutral", "subdued"];

const runtimeValue = fc.oneof(
  fc.constantFrom<unknown>(...STATUS_VALUES),
  fc.constantFrom<unknown>("constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"),
  fc.constantFrom<unknown>("agent_generating", "paused", "APPROVED", " approved", "", null),
  fc.string(),
  fc.anything(),
);

describe("status grammar invariants", () => {
  // Fix: 864994ac (#255)
  it("gives every runtime value, known or not, a readable label and a real tone", () => {
    fc.assert(
      fc.property(runtimeValue, (value) => {
        const definition = resolveStatusDefinition(value);
        expect(definition?.label).toEqual(expect.stringMatching(/\S/));
        expect(definition.description).toEqual(expect.stringMatching(/\S/));
        expect(TONES).toContain(definition.tone);

        const html = renderToStaticMarkup(<Status value={value as StatusValue} />);
        const text = html.replace(/<[^>]*>/g, "");
        expect(text.trim()).not.toBe("");
        expect(html).toContain(`data-tone="${definition.tone}"`);
        expect(html).toContain("<svg");
      }),
      { numRuns: 200 },
    );
  });
});

const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

function tokensIn(selector: RegExp) {
  const block = stylesheet.match(selector)?.[1] ?? "";
  return Object.fromEntries(
    [...block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]),
  );
}

const lightTokens = tokensIn(/:root\s*{([\s\S]*?)\n}/);
const themes: Record<string, Record<string, string>> = {
  dark: { ...lightTokens, ...tokensIn(/:root\[data-theme="dark"\]\s*{([\s\S]*?)\n}/) },
  light: lightTokens,
};

type Rgb = [number, number, number];

function rgb(value: string, tokens: Record<string, string>): Rgb {
  const reference = value.match(/^var\((--[a-z0-9-]+)\)$/)?.[1];
  if (reference) return rgb(tokens[reference] ?? "", tokens);
  const hex = value.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!hex) throw new Error(`Expected a theme color, received "${value}"`);
  return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
}

const blend = (top: Rgb, bottom: Rgb, opacity: number) =>
  top.map((channel, index) => channel * opacity + bottom[index] * (1 - opacity)) as Rgb;

function luminance(color: Rgb) {
  const [red, green, blue] = color
    .map((channel) => channel / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: Rgb, second: Rgb) {
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

describe("status badge contrast", () => {
  let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
  beforeAll(async () => {
    styleOf = await createClassStyler();
  });

  // Fix: ad78cc9e (#745)
  it("keeps every status readable at 4.5:1 in every theme, on every surface and at every density", () => {
    const failures: string[] = [];
    for (const value of STATUS_VALUES) {
      for (const compact of [false, true]) {
        const html = renderToStaticMarkup(<Status compact={compact} value={value} />);
        const className = html.match(/^<span[^>]*? class="([^"]*)"/)?.[1] ?? "";
        const styles = styleOf(className, { coarsePointer: false, widthRem: 80 });
        const opacity = styles.opacity ? Number.parseFloat(styles.opacity) / 100 : 1;

        for (const [theme, tokens] of Object.entries(themes)) {
          for (const surface of ["--surface-canvas", "--surface-sheet", "--surface-overlay"]) {
            const behind = rgb(`var(${surface})`, tokens);
            const background = rgb(styles["background-color"], tokens);
            const text = rgb(styles.color, tokens);
            const ratio = contrast(
              blend(text, behind, opacity),
              blend(background, behind, opacity),
            );
            if (ratio < 4.5) failures.push(`${value} ${theme} ${surface}: ${ratio.toFixed(2)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
