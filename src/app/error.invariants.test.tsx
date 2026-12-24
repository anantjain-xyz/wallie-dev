// @vitest-environment jsdom
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "acme" }),
  usePathname: () => "/w/acme/sessions/1",
  useRouter: () => ({ prefetch() {}, push() {}, refresh() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/recovery-session", () => ({
  readRecoverySessionState: async () => "signed_out",
}));

const appRoot = join(process.cwd(), "src/app");
const pages = readdirSync(appRoot, { recursive: true, encoding: "utf8" })
  .filter((path) => /(?:^|\/)page\.tsx$/.test(path))
  .map((path) => join(appRoot, path));

/** The boundary Next.js uses for a page: the nearest one in its own or a parent segment. */
function nearest(page: string, name: "error" | "not-found"): string | null {
  for (let segment = dirname(page); segment.startsWith(appRoot); segment = dirname(segment)) {
    const boundary = join(segment, `${name}.tsx`);
    if (existsSync(boundary)) return boundary;
  }
  return null;
}

type Boundary = { default: ComponentType<{ reset: () => void }> | (() => Promise<ReactNode>) };

/** Renders a boundary and describes what stops a visitor from carrying on. */
async function deadEnds(boundary: string, name: "error" | "not-found"): Promise<string[]> {
  const { default: Page } = (await import(/* @vite-ignore */ boundary)) as Boundary;
  const reset = vi.fn();
  // The root not-found page is an async Server Component, so its result is awaited, not mounted.
  const isAsync = Page.constructor.name === "AsyncFunction";
  const Client = Page as ComponentType<{ reset: () => void }>;
  const { container } = render(
    isAsync ? await (Page as () => Promise<ReactNode>)() : <Client reset={reset} />,
  );
  const problems: string[] = [];
  if (!container.querySelector("h1")?.textContent) problems.push("says nothing");
  if (!container.querySelector('a[href^="/"]')) problems.push("has no link to another page");
  if (name === "error") {
    for (const button of container.querySelectorAll("button")) fireEvent.click(button);
    if (reset.mock.calls.length === 0) problems.push("cannot be retried");
  }
  cleanup();
  return problems.map((problem) => `${relative(appRoot, boundary)} ${problem}`);
}

afterEach(cleanup);

describe("route failure invariants", () => {
  // Fix: 56699755 (#427)
  it.each(["error", "not-found"] as const)(
    "gives every page a nearest %s page that explains itself and offers a way on",
    async (name) => {
      const boundaries = new Map(pages.map((page) => [page, nearest(page, name)]));
      expect(boundaries.size).toBeGreaterThan(50);
      const uncovered = [...boundaries].filter(([, boundary]) => !boundary).map(([page]) => page);
      expect(uncovered, uncovered.slice(0, 5).join("\n")).toEqual([]);

      const problems: string[] = [];
      for (const boundary of new Set(boundaries.values()))
        if (boundary) problems.push(...(await deadEnds(boundary, name)));
      expect(problems, problems.slice(0, 5).join("\n")).toEqual([]);
    },
    30_000,
  );
});
