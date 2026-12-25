import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jsxSites, loadStylesheet, sourceFiles, sourceRoot } from "./stylesheet.fixtures";

const loaded = vi.hoisted(() => [] as { name: string; variable?: string }[]);

/** Every font the layout imports, whichever they are; each call is one download for a visitor. */
vi.mock("next/font/google", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./layout.tsx", import.meta.url), "utf8");
  const names = /import \{([^}]*)\} from "next\/font\/google"/.exec(source)![1]!;
  const load = (name: string) => (options: { variable?: string }) => {
    loaded.push({ name, variable: options.variable });
    return { className: `font-${name}`, variable: options.variable };
  };
  return Object.fromEntries(
    names
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => [name, load(name)]),
  );
});
vi.mock("next/server", () => ({ connection: async () => {} }));

import RootLayout from "./layout";

beforeEach(() => {
  vi.stubEnv("WALLIE_DEPLOY_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://wallie.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public-key");
});
afterEach(() => vi.unstubAllEnvs());

describe("web fonts", () => {
  // Fix: 3f265866 (#206)
  it("are each the font-family of some style in the app, through a variable the page sets, and only the root layout loads them", async () => {
    const loaders = sourceFiles(/\.tsx?$/).filter((path) =>
      /from "next\/font\//.test(readFileSync(path, "utf8")),
    );
    expect(loaders.map((path) => relative(sourceRoot, path))).toEqual(["app/layout.tsx"]);

    const modules = sourceFiles(/\.module\.css$/).map((path) => readFileSync(path, "utf8"));
    const names = jsxSites().flatMap((site) => site.classVariants.join(" ").split(/\s+/));
    const { rules } = await loadStylesheet(new Set(names), modules.join("\n"));
    const declarations = rules.flatMap((rule) => rule.declarations);
    const variablesIn = (value: string) =>
      [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]!);
    // A family can come through other variables, as --font-sans: var(--font-inter) does.
    const families = new Set(
      declarations
        .filter(({ prop }) => prop === "font-family")
        .flatMap((d) => variablesIn(d.value)),
    );
    for (const name of families)
      for (const { prop, value } of declarations)
        if (prop === name) for (const inner of variablesIn(value)) families.add(inner);

    const markup = renderToStaticMarkup(await RootLayout({ children: null }));
    const onPage = /<html[^>]* class="([^"]*)"/.exec(markup)![1]!.split(" ");
    expect(loaded.length).toBeGreaterThan(0);
    const unused = loaded.filter(
      ({ variable }) => !variable || !families.has(variable) || !onPage.includes(variable),
    );
    expect(unused.map(({ name, variable }) => `${name} as ${variable}`)).toEqual([]);
  }, 20_000);
});
