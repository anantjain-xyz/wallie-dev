// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import fc from "fast-check";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({ variable: "font-mono" }),
  Inter: () => ({ variable: "font-sans" }),
}));
vi.mock("next/server", () => ({ connection: async () => {} }));

import AuthorizeLayout from "@/app/oauth/authorize/layout";
import { SplashShell } from "@/components/auth/splash-shell";

import RootLayout from "./layout";
import { jsxSites, sourceRoot } from "./stylesheet.fixtures";

const appRoot = join(sourceRoot, "app");

/** Pages and the boundaries that replace them, apart from the development gallery. */
const screens = readdirSync(appRoot, { recursive: true, encoding: "utf8" }).filter(
  (path) => /(?:^|\/)(?:page|error|not-found)\.tsx$/.test(path) && !path.startsWith("dev/"),
);

const importsByFile = new Map<string, string[]>();

function importsOf(file: string): string[] {
  const known = importsByFile.get(file);
  if (known) return known;
  const found = [
    ...readFileSync(file, "utf8").matchAll(/(?:from\s+|import\(\s*)"((?:@|\.{1,2})\/[^"]+)"/g),
  ].flatMap(([, specifier]) => {
    const base = specifier!.startsWith("@/")
      ? join(sourceRoot, specifier!.slice(2))
      : join(dirname(file), specifier!);
    return [".tsx", ".ts", "/index.tsx", "/index.ts"].map((end) => base + end).filter(existsSync);
  });
  importsByFile.set(file, found);
  return found;
}

/** The screen, the layouts around it, and every module they load. */
function modulesOf(screen: string): Set<string> {
  const queue = [join(appRoot, screen)];
  for (let segment = dirname(queue[0]!); segment !== appRoot; segment = dirname(segment)) {
    const layout = join(segment, "layout.tsx");
    if (existsSync(layout)) queue.push(layout);
  }
  const modules = new Set<string>();
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (modules.has(file)) continue;
    modules.add(file);
    queue.push(...importsOf(file));
  }
  return modules;
}

beforeEach(() => {
  vi.stubEnv("WALLIE_DEPLOY_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://wallie.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public-key");
});

afterEach(() => vi.unstubAllEnvs());

describe("RootLayout invariants", () => {
  // Fix: de72c359
  it("starts every page with a skip link whose target is the page's one main element", async () => {
    const shells: Array<(props: { children: ReactNode }) => ReactNode> = [
      AuthorizeLayout,
      SplashShell,
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...shells),
        fc.array(fc.webPath(), { maxLength: 4 }),
        async (Shell, links) => {
          const markup = renderToStaticMarkup(
            await RootLayout({
              children: (
                <Shell>
                  {links.map((href, index) => (
                    <a href={href} key={index}>
                      Link
                    </a>
                  ))}
                </Shell>
              ),
            }),
          );
          const page = new DOMParser().parseFromString(markup, "text/html");
          const first = page.querySelector("a[href], button, input, [tabindex='0']");
          const target = first?.getAttribute("href") ?? "none";
          expect(target).toMatch(/^#./);
          const targets = page.querySelectorAll(target);
          expect(targets).toHaveLength(1);
          expect(targets[0]!.tagName).toBe("MAIN");
        },
      ),
      { includeErrorInReport: true, numRuns: 15 },
    );
  });

  // Fix: de72c359
  it("gives every screen exactly one module that renders the skip link's target", () => {
    const sites = jsxSites();
    const link = sites.find((site) => site.classVariants.includes("ui-skip-link"));
    const id = link?.literal("href")?.replace("#", "");
    const targets = sites.filter((site) => id && site.literal("id") === id);
    expect(targets.filter(({ tag }) => tag !== "main")).toEqual([]);
    expect(screens.length).toBeGreaterThan(60);

    const loaded = new Set<string>();
    const wrong = screens.flatMap((screen) => {
      const modules = modulesOf(screen);
      for (const file of modules) loaded.add(file);
      const found = targets.filter(({ file }) => modules.has(join(sourceRoot, file)));
      return found.length === 1 ? [] : [`${screen}: ${found.length} targets`];
    });
    expect(wrong, wrong.slice(0, 5).join("\n")).toEqual([]);

    // A main element without the id would be a page, or a branch of one, that the link misses.
    const missed = sites.filter(
      ({ file, literal, tag }) =>
        tag === "main" && literal("id") !== id && loaded.has(join(sourceRoot, file)),
    );
    expect(missed.map(({ file, line }) => `${file}:${line}`)).toEqual([]);
  }, 30_000);
});
