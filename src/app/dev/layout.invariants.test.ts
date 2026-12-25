import { readdirSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import DevLayout from "./layout";

type Page = (props: { params: Promise<object>; searchParams: Promise<object> }) => unknown;

const dev = path.join(process.cwd(), "src/app/dev");
const pages: [string, Page][] = [];
// The onboarding fixture has no default view: it answers 404 unless a known state is named.
const queries: Record<string, object> = { "onboarding/page.tsx": { state: "loading" } };

/** Whether a request for the fixture gets past the layout and the page's own guard. */
async function opens(file: string, page: Page) {
  try {
    DevLayout({ children: null });
    await page({ params: Promise.resolve({}), searchParams: Promise.resolve(queries[file] ?? {}) });
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("NEXT_HTTP_ERROR_FALLBACK;404"))
      return false;
    throw error;
  }
}

describe("development fixture pages", () => {
  beforeAll(async () => {
    const files = readdirSync(dev, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((name) => /(^|\/)page\.tsx$/.test(name))) {
      const loaded = (await import(path.join(dev, file))) as { default: Page };
      pages.push([file, loaded.default]);
    }
  }, 120_000);
  afterEach(() => vi.unstubAllEnvs());

  // Fix: ab4c4de5 (#407)
  it("open on every preview and development deployment, whatever NODE_ENV says, and never in production", async () => {
    expect(pages.length).toBeGreaterThan(20);
    const named = ["preview", "development", "production"];
    for (const explicit of [undefined, ...named]) {
      for (const vercel of [...named, undefined]) {
        for (const node of ["production", "development", "test"]) {
          vi.stubEnv("WALLIE_DEPLOY_ENV", explicit);
          vi.stubEnv("VERCEL_ENV", vercel);
          vi.stubEnv("NODE_ENV", node);
          const production = (explicit ?? vercel ?? node) === "production";
          for (const [file, page] of pages) {
            const where = `${file} with ${JSON.stringify({ explicit, vercel, node })}`;
            expect(await opens(file, page), where).toBe(!production);
          }
        }
      }
    }
  });
});
