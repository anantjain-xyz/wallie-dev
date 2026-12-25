// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import FailureGroupsError from "./error";

const url = vi.hoisted(() => ({ search: "", workspaceSlug: "paper" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: url.workspaceSlug }),
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(url.search),
}));

afterEach(cleanup);

describe("Failure groups error page", () => {
  // Fix: 762a13ee (#886)
  it("returns to the groups of the factory in the URL, whatever that factory value is", () => {
    const factory = fc.oneof(fc.uuid(), fc.string({ minLength: 1 }));
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
        fc.oneof({ arbitrary: factory, weight: 4 }, { arbitrary: fc.constant(null), weight: 1 }),
        fc.record({ after: fc.uuid(), symptom: fc.string() }, { requiredKeys: [] }),
        (workspaceSlug, requested, rest) => {
          url.workspaceSlug = workspaceSlug;
          url.search = new URLSearchParams({
            ...rest,
            ...(requested === null ? {} : { factory: requested }),
          }).toString();
          const { unmount } = render(<FailureGroupsError reset={() => {}} />);
          const link = screen.getByRole("link", { name: "Back to failure groups" });
          const target = new URL(link.getAttribute("href")!, "https://wallie.test");
          unmount();
          expect(target.pathname).toBe(`/w/${workspaceSlug}/failure-groups`);
          expect(target.searchParams.get("factory")).toBe(requested);
        },
      ),
      { numRuns: 30 },
    );
  });
});
