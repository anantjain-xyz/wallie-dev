// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "paper" }),
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(url.search),
}));

// Run detail returns to the runs list it was opened from; run-inspector-failure.test.tsx covers it.
const boundaries = import.meta.glob(["./*/**/error.tsx", "!./runs/**"], {
  eager: true,
}) as unknown as Record<string, { default: ComponentType<{ reset: () => void }> }>;

afterEach(cleanup);

describe("error pages under a factory", () => {
  it("finds the boundaries", () => {
    expect(Object.keys(boundaries)).toContain("./agents/error.tsx");
  });

  it.each(Object.entries(boundaries))(
    "leads back to the factory in the URL, or to none when it has none: %s",
    (_file, { default: Boundary }) => {
      fc.assert(
        fc.property(
          fc.option(fc.oneof(fc.uuid(), fc.string({ minLength: 1 })), { freq: 4, nil: null }),
          (factory) => {
            url.search = new URLSearchParams({
              after: "cursor",
              ...(factory === null ? {} : { factory }),
            }).toString();
            const { unmount } = render(<Boundary reset={() => {}} />);
            const href = screen.getByRole("link", { name: /^Back to / }).getAttribute("href")!;
            unmount();
            expect(new URL(href, "https://wallie.test").searchParams.get("factory")).toBe(factory);
          },
        ),
        { numRuns: 20 },
      );
    },
  );
});
