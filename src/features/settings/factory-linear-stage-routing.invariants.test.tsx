// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { FactoryLinearStageRoutingControls } from "@/features/settings/factory-linear-stage-routing";

afterEach(cleanup);

const slugs = ["plan", "build", "land", "review"] as const;
const idOf = (slug: string) => `id-${slug}`;
const slug = fc.constantFrom(...slugs);
/** A saved target: its stage may be gone, replaced or renamed since the save, or saved without an ID. */
const target = fc.record({
  slug,
  id: fc.constantFrom("current", "replaced", "none"),
  oldSlug: fc.boolean(),
});

describe("factory Linear stage routing", () => {
  // Fix: 273be85c (#838)
  it("marks a saved rework or landing stage unavailable exactly when no current stage has its ID or slug, and shows the stage's name otherwise", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(slug, { minLength: 1, maxLength: slugs.length }),
        target,
        fc.option(target),
        fc.boolean(),
        (current, rework, land, canManage) => {
          cleanup();
          const saved = (route: typeof rework) => ({
            id: route.id === "none" ? null : route.id === "current" ? idOf(route.slug) : "id-gone",
            slug: route.oldSlug ? `old-${route.slug}` : route.slug,
          });
          const { unmount } = render(
            <FactoryLinearStageRoutingControls
              factoryId="factory"
              factoryName="Core"
              view={{
                canManage,
                revisionId: null,
                routing: {
                  landStageId: land && saved(land).id,
                  landStageSlug: land && saved(land).slug,
                  reworkStageId: saved(rework).id,
                  reworkStageSlug: saved(rework).slug,
                },
                stages: current.map((name) => ({
                  id: idOf(name),
                  name: `The ${name} stage`,
                  slug: name,
                })),
              }}
              workspaceId="workspace"
            />,
          );
          const expected = (route: typeof rework) =>
            current.includes(route.slug) && (route.id === "current" || !route.oldSlug)
              ? `The ${route.slug} stage`
              : "Saved stage unavailable";
          const shown = (label: string) =>
            screen.getByRole("combobox", { name: label }).textContent;
          expect(shown("Rework stage")).toBe(expected(rework));
          expect(shown("Stage for automated landing")).toBe(
            land ? expected(land) : "Manual merge (no agent stage)",
          );
          unmount();
        },
      ),
      {
        examples: [[["plan"], { slug: "build", id: "current", oldSlug: false }, null, true]],
        numRuns: 40,
      },
    );
  });
});
