import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceAvatarSection } from "@/features/settings/workspace-avatar-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

type Theme = "dark" | "light";
type TokenMap = Record<string, string>;

const semanticPairings = [
  {
    foreground: "text-primary",
    backgrounds: ["surface-canvas", "surface-sheet", "surface-overlay", "control-muted", "pill"],
  },
  {
    foreground: "text-secondary",
    backgrounds: ["surface-canvas", "surface-sheet", "surface-overlay", "control-muted", "pill"],
  },
  {
    foreground: "primary",
    backgrounds: ["surface-canvas", "surface-sheet", "surface-overlay", "primary-soft"],
  },
  { foreground: "primary-foreground", backgrounds: ["primary"] },
  { foreground: "warning", backgrounds: ["surface-sheet", "surface-overlay", "warning-soft"] },
  { foreground: "danger", backgrounds: ["surface-sheet", "surface-overlay", "danger-soft"] },
  { foreground: "success", backgrounds: ["surface-sheet", "surface-overlay", "success-soft"] },
] as const;

const boundaryPairings = [
  {
    foreground: "border-control",
    backgrounds: ["surface-sheet", "surface-overlay", "control-hover"],
  },
  {
    foreground: "border-control-hover",
    backgrounds: ["surface-sheet", "surface-overlay", "control-hover", "control-muted"],
  },
  {
    foreground: "focus-ring",
    backgrounds: ["surface-canvas", "surface-sheet", "surface-overlay", "control-muted"],
  },
] as const;

function declarations(block: string): TokenMap {
  return Object.fromEntries(
    [...block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]),
  );
}

function themeTokens(theme: Theme): TokenMap {
  const lightBlock = stylesheet.match(/:root\s*{([\s\S]*?)\n}/)?.[1];
  const darkBlock = stylesheet.match(/:root\[data-theme="dark"\]\s*{([\s\S]*?)\n}/)?.[1];

  if (!lightBlock || !darkBlock) throw new Error("Theme token blocks are missing");

  return theme === "light"
    ? declarations(lightBlock)
    : { ...declarations(lightBlock), ...declarations(darkBlock) };
}

function resolveToken(name: string, tokens: TokenMap, visited = new Set<string>()): string {
  if (visited.has(name)) throw new Error(`Circular token reference: ${name}`);
  visited.add(name);

  const value = tokens[name];
  if (!value) throw new Error(`Missing token: ${name}`);

  const reference = value.match(/^var\(--([a-z0-9-]+)\)$/)?.[1];
  return reference ? resolveToken(reference, tokens, visited) : value;
}

function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Expected a hex color, received ${hex}`);

  const [red, green, blue] = hex
    .slice(1)
    .match(/.{2}/g)!
    .map((channel) => Number.parseInt(channel, 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(first: string, second: string): number {
  const firstLuminance = luminance(first);
  const secondLuminance = luminance(second);

  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}

function focusVisibleBlocks(): { selector: string; body: string }[] {
  return [...stylesheet.matchAll(/:where\(([\s\S]*?)\):focus-visible\s*{([\s\S]*?)\}/g)].map(
    (match) => ({ selector: match[1], body: match[2] }),
  );
}

function focusVisibleRules(selector: string): string[] {
  return focusVisibleBlocks()
    .filter((block) => block.selector.includes(selector))
    .map((block) => block.body);
}

function chromeFocusSelector(): string {
  const match = stylesheet.match(
    /Unlayered so one focus contract[\s\S]*?:where\(([\s\S]*?)\):focus-visible\s*\{/u,
  );

  if (!match?.[1]) throw new Error("Chrome focus-visible rule missing");

  return match[1];
}

function textEntryFocusRule(): { selector: string; body: string } {
  const match = stylesheet.match(
    /Unlayered text-entry:[\s\S]*?:where\(([\s\S]*?)\):focus-visible\s*\{([\s\S]*?)\}/u,
  );

  if (!match?.[1] || match[2] === undefined) {
    throw new Error("text-entry focus-visible rule missing");
  }

  return { selector: match[1], body: match[2] };
}

describe.each(["light", "dark"] as const)("%s semantic theme", (theme) => {
  const tokens = themeTokens(theme);

  it("keeps the avatar's hover label readable over a photo of any brightness", () => {
    const markup = renderToStaticMarkup(
      createElement(WorkspaceAvatarSection, {
        canManage: true,
        setFlashMessage: () => undefined,
        workspace: {
          avatarPath: "a",
          avatarUrl: "/a.png",
          id: "workspace",
          name: "Acme",
          slug: "acme",
        },
      }),
    );
    const [, scrim, opacity, label] = markup.match(
      /absolute inset-0 [^"]*bg-([a-z]+)\/(\d+)[^"]*text-([a-z]+) /,
    )!;
    const token = (name: string) =>
      resolveToken(name === "canvas" ? "surface-canvas" : name, tokens);
    // Any photo lies between these two, and so does what the scrim makes of it.
    for (const photo of ["#000000", "#ffffff"]) {
      const shown = [1, 3, 5].map((at) => {
        const channel = (hex: string) => Number.parseInt(hex.slice(at, at + 2), 16);
        const share = Number(opacity) / 100;
        return Math.round(channel(token(scrim)) * share + channel(photo) * (1 - share))
          .toString(16)
          .padStart(2, "0");
      });
      expect(contrastRatio(token(label), `#${shown.join("")}`), photo).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(["surface-canvas", "surface-sheet", "surface-overlay"])(
    "keeps decorative borders quiet on %s, below control contrast",
    (background) => {
      const surface = resolveToken(background, tokens);
      const resting = contrastRatio(resolveToken("border", tokens), surface);
      const emphasized = contrastRatio(resolveToken("border-strong", tokens), surface);
      const control = contrastRatio(resolveToken("border-control", tokens), surface);

      expect(resting).toBeLessThan(1.6);
      expect(emphasized).toBeGreaterThan(resting);
      expect(emphasized).toBeLessThan(control);
    },
  );

  it.each(
    semanticPairings.flatMap(({ foreground, backgrounds }) =>
      backgrounds.map((background) => ({ foreground, background })),
    ),
  )("keeps $foreground on $background at 4.5:1 or better", ({ foreground, background }) => {
    const ratio = contrastRatio(resolveToken(foreground, tokens), resolveToken(background, tokens));

    expect(ratio, `${theme} ${foreground}/${background}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(
    boundaryPairings.flatMap(({ foreground, backgrounds }) =>
      backgrounds.map((background) => ({ foreground, background })),
    ),
  )("keeps $foreground against $background at 3:1 or better", ({ foreground, background }) => {
    const ratio = contrastRatio(resolveToken(foreground, tokens), resolveToken(background, tokens));

    expect(ratio, `${theme} ${foreground}/${background}`).toBeGreaterThanOrEqual(3);
  });
});

describe("shared interaction accessibility tokens", () => {
  it.each(["ui-button", "ui-button-primary", "ui-button-danger"])(
    "defines the %s button primitive",
    (primitive) => {
      expect(stylesheet).toMatch(new RegExp(`\\.${primitive}\\s*\\{`, "u"));
    },
  );

  it("does not reference a separate secondary button class in source", () => {
    const undefinedClass = ["ui-button", "secondary"].join("-");
    const source = join(process.cwd(), "src");
    const matches = readdirSync(source, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:[jt]sx?|css|mdx?)$/u.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => readFileSync(path, "utf8").includes(undefinedClass));
    expect(matches).toEqual([]);
  });

  it("uses one two-layer focus-visible indicator, including an inset unclipped variant", () => {
    expect(stylesheet).toContain(":focus-visible {");
    expect(stylesheet).toContain("outline: 2px solid var(--focus-ring);");
    expect(stylesheet).toContain("outline-offset: 2px;");
    expect(stylesheet).toContain("box-shadow: 0 0 0 2px var(--focus-ring-contrast);");
    expect(stylesheet).toContain("outline-offset: -4px;");
    expect(stylesheet).toContain("box-shadow: inset 0 0 0 2px var(--focus-ring-contrast);");
  });

  it("bounds off-screen rendering and reveals interactive contained content", () => {
    expect(stylesheet).toMatch(/\.session-list-row\s*\{[^}]*content-visibility: auto;/u);
    expect(stylesheet).toMatch(/\.run-history-group\s*\{[^}]*content-visibility: auto;/u);
    expect(stylesheet).toContain("contain-intrinsic-size: auto 0 auto 55px;");
    expect(stylesheet).toMatch(/:focus-within,[\s\S]*content-visibility: visible;/u);
    expect(stylesheet).toMatch(
      /\.content-visibility-interacting\s*\{[^}]*content-visibility: visible;/u,
    );
  });

  it.each([".ui-menu-item", ".ui-select-item"])(
    "keeps the primary outline and inset contrast layer on %s",
    (selector) => {
      const rules = focusVisibleRules(selector);

      expect(rules.some((rule) => rule.includes("outline: 2px solid var(--focus-ring);"))).toBe(
        true,
      );
      expect(
        rules.some((rule) =>
          rule.includes("box-shadow: inset 0 0 0 2px var(--focus-ring-contrast);"),
        ),
      ).toBe(true);
    },
  );

  it.each([".ui-menu-item", ".ui-select-item"])(
    "uses a pointer cursor on enabled %s overlay items",
    (selector) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = stylesheet.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`, "u"));

      if (!match?.[1]) throw new Error(`Missing ${selector} rule`);

      expect(match[1]).toContain("cursor-pointer");
      expect(match[1]).not.toContain("cursor-default");
    },
  );

  it("keeps the two-layer ring on chrome controls, not text entry", () => {
    const chromeSelector = chromeFocusSelector();

    expect(chromeSelector).toMatch(/\bbutton\b/);
    expect(chromeSelector).toMatch(/\bselect\b/);
    expect(chromeSelector).toContain('[role="combobox"]');
    expect(chromeSelector).toContain('input[type="checkbox"]');
    expect(chromeSelector).toContain('input[type="radio"]');
    expect(chromeSelector).toContain('input[type="file"]');
    expect(chromeSelector).not.toMatch(/(?:^|,)\s*input\s*,/u);
    expect(chromeSelector).not.toMatch(/(?:^|,)\s*textarea\s*(?:,|$)/u);
  });

  it("uses an in-control text-entry focus indicator without an outer halo", () => {
    const textEntry = textEntryFocusRule();

    expect(textEntry.selector).toContain("textarea");
    expect(textEntry.selector).toContain('[role="textbox"]');
    expect(textEntry.selector).toContain('input:not([type="button"])');
    expect(textEntry.selector).toContain('[type="checkbox"]');
    expect(textEntry.selector).toContain('[type="file"]');
    expect(textEntry.body).toContain("outline: none;");
    expect(textEntry.body).toContain("outline-offset: 0;");
    expect(textEntry.body).toContain("border-color: var(--accent);");
    expect(textEntry.body).toContain("box-shadow: inset 0 0 0 1px var(--accent);");
    expect(textEntry.body).not.toContain("outline: 2px solid var(--focus-ring);");
    expect(textEntry.body).not.toContain("box-shadow: 0 0 0 2px var(--focus-ring-contrast);");
    expect(stylesheet).toContain(".ui-input:focus-visible,");
    expect(stylesheet).toContain(".ui-textarea:focus-visible {");
    expect(stylesheet).toMatch(
      /\.ui-input:focus-visible,[\s\S]*?\.ui-textarea:focus-visible\s*\{[\s\S]*?border-color: var\(--accent\);/u,
    );
  });

  it("restores a CanvasText focus outline on text fields in forced-colors", () => {
    expect(stylesheet).toMatch(
      /@media \(forced-colors: active\)\s*\{[\s\S]*textarea[\s\S]*outline: 2px solid CanvasText;[\s\S]*outline-offset: 2px;/u,
    );
  });

  it("marks selected navigation by fill, with a forced-colors ring instead of a side stripe", () => {
    expect(stylesheet).not.toContain("border-inline-start: 2px solid var(--accent);");
    expect(stylesheet).not.toMatch(/\.ui-factory-nav-link\s*\{[^}]*border-s-2/u);
    // The Settings rail sets its classes in TSX, so check its source too.
    const settingsNav = readFileSync(
      join(process.cwd(), "src/features/settings/settings-nav.tsx"),
      "utf8",
    );
    expect(settingsNav).toContain("ui-factory-nav-link");
    expect(settingsNav).not.toMatch(/border-s-2|aria-\[current=page\]:(?:border|bg)-accent/u);
    expect(settingsNav).not.toContain("settings-anchor-active");
    expect(stylesheet).toMatch(
      /@media \(forced-colors: active\)\s*\{[^@]*\.ui-shell-nav-link\[aria-current="page"\],\s*\.ui-factory-nav-link\[aria-current="page"\],\s*\.ui-filter-chip-active\s*\{\s*outline: 2px solid Highlight;\s*outline-offset: -2px;/u,
    );
  });

  it("rings the selected view-tab pill in forced-colors, with a distinct focus ring", () => {
    expect(stylesheet).toMatch(
      /@media \(forced-colors: active\)\s*\{[^@]*\.ui-view-tab\[aria-current="page"\] \.ui-view-tab-pill\s*\{\s*outline: 2px solid Highlight;\s*outline-offset: -2px;/u,
    );
    expect(stylesheet).toMatch(
      /@media \(forced-colors: active\)\s*\{[^@]*\.ui-view-tab\[aria-current="page"\]:focus-visible \.ui-view-tab-pill\s*\{\s*outline: 4px solid CanvasText;\s*outline-offset: -4px;\s*\}/u,
    );
  });

  it("keeps decorative keycap borders visible in forced-colors", () => {
    expect(stylesheet).toMatch(
      /@media \(forced-colors: active\)\s*\{[\s\S]*?\.ui-kbd\s*\{\s*border: 1px solid currentColor;/u,
    );
  });

  it("keeps keyboard focus distinct from the forced-colors selected ring without box-shadow", () => {
    const forcedSelectedFocus = stylesheet.match(
      /@media \(forced-colors: active\)\s*\{[^@]*?\.ui-shell-nav-link\[aria-current="page"\]:focus-visible,\s*\.ui-factory-nav-link\[aria-current="page"\]:focus-visible,\s*\.ui-filter-chip-active:focus-visible\s*\{([^}]*)\}/u,
    )?.[1];
    expect(forcedSelectedFocus).toBeDefined();
    // Thicker than the 2px selected ring and in a different system colour.
    expect(forcedSelectedFocus).toMatch(
      /^\s*outline: 4px solid CanvasText;\s*outline-offset: -4px;\s*$/u,
    );
    expect(forcedSelectedFocus).not.toContain("box-shadow");
  });

  it("provides pressed feedback and responsive desktop/touch targets", () => {
    expect(stylesheet).toContain(":active:not(:disabled)");
    expect(stylesheet).toContain("transform: translateY(1px);");
    expect(stylesheet).toContain("min-width: 32px;");
    expect(stylesheet).toContain("@media (pointer: coarse), (max-width: 767px)");
    expect(stylesheet).toContain("min-width: 44px;");
    expect(stylesheet).toContain("min-height: 44px;");
    expect(stylesheet).toContain(".ui-shell-nav-link,");
    expect(stylesheet).toContain(".ui-touch-target,");
    expect(stylesheet).toContain("grid-template-columns: repeat(6, minmax(2.75rem, 1fr));");
    expect(stylesheet).toContain("container-name: email-code-form;");
    expect(stylesheet).toContain("@container email-code-form (max-width: 19rem)");
    expect(stylesheet).toContain("grid-template-columns: repeat(3, minmax(2.75rem, 1fr));");
    expect(stylesheet).not.toContain("minmax(44px, 1fr)");
    expect(stylesheet).not.toContain("@container email-code-form (max-width: 283px)");
  });

  it("keeps text entry at 16px on touch and phone widths so iOS does not zoom on focus", () => {
    const rule = stylesheet.match(
      /@media \(pointer: coarse\), \(max-width: 767px\) \{\s*:where\(\s*input:not\(([^)]*)\),\s*select,\s*textarea\s*\):not\(([^)]*)\) \{\s*font-size: 16px;\s*\}/u,
    );
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toContain('[type="checkbox"]');
    expect(rule?.[1]).toContain('[type="radio"]');
    // Larger display fields (the 22px code and session title inputs) keep their size.
    expect(rule?.[2]).toContain('[class*="text-[2"]');
  });

  it("keeps overlays inside inline safe areas and focusable scroll regions visible", () => {
    expect(stylesheet).toContain("--overlay-gutter-inline: max(");
    expect(stylesheet).toContain("env(safe-area-inset-left)");
    expect(stylesheet).toContain("env(safe-area-inset-right)");
    expect(stylesheet).toContain('[role="region"][tabindex]');
  });
});

describe("Liquid Glass surface contract", () => {
  it("defines only canvas, primary sheet, and overlay as hierarchy surfaces", () => {
    expect(stylesheet).toContain("--surface-canvas:");
    expect(stylesheet).toContain("--surface-sheet:");
    expect(stylesheet).toContain("--surface-overlay:");
    expect(stylesheet).not.toMatch(/--(?:canvas|sheet|raised|surface-strong|surface-muted):/u);
  });

  it("nests radii from content to overlay and reserves elevation for overlays", () => {
    const tokens = themeTokens("light");
    const radii = ["content-radius", "panel-radius", "overlay-radius"].map((name) =>
      Number.parseInt(tokens[name], 10),
    );
    expect(radii[0]).toBeGreaterThan(0);
    expect(radii).toEqual([...radii].sort((first, second) => first - second));
    expect(stylesheet).toContain("box-shadow: var(--shadow-elevated);");
    expect(stylesheet).not.toContain("--shadow-ambient:");
    expect(stylesheet).not.toContain("--shadow-control:");
  });

  it("rounds status and compact controls fully", () => {
    expect(stylesheet).toMatch(/\.ui-status\s*\{[\s\S]*?rounded-full/u);
    expect(stylesheet).toMatch(/\.ui-filter-chip\s*\{[^}]*rounded-full/u);
    expect(stylesheet).toMatch(/\.ui-icon-button\s*\{[^}]*rounded-full/u);
  });

  it("keeps the page plain: white in the light theme, near-black in the dark one", () => {
    expect(resolveToken("page", themeTokens("light"))).toBe("#ffffff");
    expect(resolveToken("page", themeTokens("dark"))).toBe("#111110");
    expect(stylesheet).toMatch(/\n  html \{[^}]*background-color: var\(--page\);/u);
    expect(stylesheet).not.toContain("radial-gradient(60vmax");
  });

  it.each(["light", "dark"] as const)("keeps text readable on the page in %s", (theme) => {
    const tokens = themeTokens(theme);
    const page = resolveToken("page", tokens);
    for (const text of ["text-primary", "text-secondary", "primary"]) {
      expect(contrastRatio(resolveToken(text, tokens), page), text).toBeGreaterThanOrEqual(4.5);
    }
  });
});
