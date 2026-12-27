// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => ({ search: "", workspaceSlug: "paper" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: url.workspaceSlug }),
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(url.search),
}));

// Run detail returns to the runs list it was opened from; run-inspector-failure.test.tsx covers it.
const boundaries = import.meta.glob(["./*/**/error.tsx", "!./runs/**"], {
  eager: true,
}) as unknown as Record<string, { default: ComponentType<{ reset: () => void }> }>;

/** Where a boundary leads when that is not the list page it guards. */
const OTHER_PAGES: Record<string, string> = {
  "./connectors/error.tsx": "factory",
  "./workflows/[workflowId]/error.tsx": "workflows",
};

afterEach(cleanup);

describe("error pages under a factory", () => {
  it("finds the boundaries", () => {
    expect(Object.keys(boundaries)).toContain("./agents/error.tsx");
  });

  // Fix: 762a13ee (#886)
  it.each(Object.entries(boundaries))(
    "leads back to its page in the factory in the URL, or in none when it has none: %s",
    (file, { default: Boundary }) => {
      fc.assert(
        fc.property(
          fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
          fc.option(fc.oneof(fc.uuid(), fc.string({ minLength: 1 })), { freq: 4, nil: null }),
          (workspaceSlug, factory) => {
            url.workspaceSlug = workspaceSlug;
            url.search = new URLSearchParams({
              after: "cursor",
              ...(factory === null ? {} : { factory }),
            }).toString();
            const { unmount } = render(<Boundary reset={() => {}} />);
            const href = screen.getByRole("link", { name: /^Back to / }).getAttribute("href")!;
            unmount();
            const target = new URL(href, "https://wallie.test");
            const page = OTHER_PAGES[file] ?? file.split("/")[1];
            expect(target.pathname).toBe(`/w/${workspaceSlug}/${page}`);
            expect(target.searchParams.get("factory")).toBe(factory);
          },
        ),
        { numRuns: 20 },
      );
    },
  );
});
