import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { findPagesDir } from "next/dist/lib/find-pages-dir";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const refreshed = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/supabase/middleware", () => ({ updateSupabaseSession: refreshed.session }));

const root = process.cwd();
/** Export forms Next.js accepts for a request interceptor. */
const INTERCEPTOR =
  /export\s+(?:default\b|(?:async\s+)?function\s+(?:proxy|middleware)\b|(?:const|let)\s+(?:proxy|middleware)\b|\{[^}]*\b(?:proxy|middleware|default)\b[^}]*\})/;

/** Every source file that is written to intercept requests, wherever it is. */
function interceptors(directory = root): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : interceptors(file);
    return /^(?:proxy|middleware)\.[jt]sx?$/.test(entry.name) &&
      INTERCEPTOR.test(readFileSync(file, "utf8"))
      ? [path.relative(root, file)]
      : [];
  });
}

describe("request interception", () => {
  // Fix: a38e7ac1 (#924)
  it("has every interceptor file beside the app directory, where Next.js loads it, and refreshes the session on every page and API path", async () => {
    const { appDir, pagesDir } = findPagesDir(root);
    const loadedFrom = path.relative(root, path.dirname((pagesDir ?? appDir)!));
    expect(interceptors().map((file) => path.dirname(file))).toEqual([loadedFrom]);

    const loaded = (await import(
      pathToFileURL(path.join(root, interceptors()[0]!)).href
    )) as typeof import("./proxy");
    const response = new Response();
    refreshed.session.mockResolvedValue(response);
    const segment = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,8}$/);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("", "/w", "/api", "/login", "/invite"),
        fc.array(segment, { maxLength: 4 }),
        fc.option(segment, { nil: null }),
        async (area, segments, query) => {
          const url = `http://localhost${[area, ...segments].join("/") || "/"}${query ? `?q=${query}` : ""}`;
          expect(unstable_doesMiddlewareMatch({ config: loaded.config, url })).toBe(true);
          expect(await loaded.proxy(new NextRequest(url))).toBe(response);
        },
      ),
    );
  });
});
