import { readFileSync } from "node:fs";
import { relative } from "node:path";

import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

// These modules load with one installation's settings, as they do while it is built.
const { createBrowserClient } = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://build.example";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://build-supabase.example";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "build-key";
  return { createBrowserClient: vi.fn() };
});
vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({ variable: "font-mono" }),
  Inter: () => ({ variable: "font-sans" }),
}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@supabase/ssr", () => ({ createBrowserClient }));

import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

import RootLayout, { generateMetadata } from "./layout";
import { sourceFiles, sourceRoot } from "./stylesheet.fixtures";

afterEach(() => vi.unstubAllEnvs());

function BrowserClient() {
  createSupabaseBrowserClient(useSupabasePublicConfig());
  return null;
}

/**
 * Only the worker reads this one. The web server loads the module for an export it re-exports, but
 * runs none of its trials.
 */
const WORKER_ONLY = ["lib/factory-benchmarks/qualified-trial.ts"];

describe("runtime configuration", () => {
  // Fix: 8faa0b6d (#475)
  it("gives the page address and the browser's Supabase client the settings the server runs with, not those it was built with", async () => {
    const host = fc.stringMatching(/^[a-z]{1,10}$/);
    await fc.assert(
      fc.asyncProperty(
        host.map((name) => `https://${name}.example`),
        host.map((name) => `https://${name}.supabase.example`),
        fc.stringMatching(/^[a-z0-9_]{1,20}$/),
        async (appUrl, url, publishableKey) => {
          vi.stubEnv("NEXT_PUBLIC_APP_URL", appUrl);
          vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
          vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", publishableKey);
          createBrowserClient.mockClear();
          renderToStaticMarkup(await RootLayout({ children: <BrowserClient /> }));
          expect(createBrowserClient.mock.calls).toEqual([
            [url, publishableKey, expect.anything()],
          ]);
          expect(`${(await generateMetadata()).metadataBase}`).toBe(`${appUrl}/`);
        },
      ),
      { numRuns: 30 },
    );
  });

  // Fix: 8faa0b6d (#475). Next replaces `process.env.NEXT_PUBLIC_*` with the build's value.
  it("names no NEXT_PUBLIC variable directly on process.env in any module but one that only the worker runs", () => {
    const paths = sourceFiles(/\.tsx?$/);
    expect(paths.length).toBeGreaterThan(1000);
    const inlined = paths.flatMap((path) => {
      const text = readFileSync(path, "utf8");
      if (!text.includes("NEXT_PUBLIC_") || WORKER_ONLY.includes(relative(sourceRoot, path)))
        return [];
      const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
      const found: string[] = [];
      const visit = (node: ts.Node) => {
        const name = ts.isPropertyAccessExpression(node)
          ? node.name.text
          : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
            ? node.argumentExpression.text
            : "";
        if (
          name.startsWith("NEXT_PUBLIC_") &&
          (node as ts.PropertyAccessExpression).expression.getText(file) === "process.env"
        )
          found.push(`${relative(sourceRoot, path)}: ${node.getText(file)}`);
        ts.forEachChild(node, visit);
      };
      visit(file);
      return found;
    });
    expect(inlined).toEqual([]);
  });
});
