// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";
import type { MaintenanceTickResponse } from "@/lib/maintenance/contracts";

import { MaintenanceIsland } from "./islands/setup-usage-islands";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ids = fc.array(fc.uuid(), { maxLength: 2 });
const count = fc.nat({ max: 3 });
const incomplete = fc.record({ incomplete: fc.constant(true as const) }, { requiredKeys: [] });
const finished: fc.Arbitrary<MaintenanceTickResponse> = fc.record({
  cleanup: fc.option(
    fc
      .record({
        retriedJobIds: ids,
        stalledRunIds: ids,
        stoppedSandboxIds: ids,
        terminalErroredJobIds: ids,
      })
      .chain((cleanup) => incomplete.map((more) => ({ ...cleanup, ...more }))),
  ),
  githubVerification: fc.option(
    fc
      .record({ checked: count, failed: count, refreshed: count })
      .chain((checks) => incomplete.map((more) => ({ ...checks, ...more }))),
  ),
  reconciliation: fc.option(
    fc
      .record({ canceled: count, checked: count, rateLimited: fc.boolean() })
      .chain((checks) => incomplete.map((more) => ({ ...checks, ...more }))),
  ),
});
/** Every way a maintenance request can end. */
const answers = fc.oneof(
  { arbitrary: finished.map((body) => () => Response.json(body)), weight: 3 },
  fc
    .constantFrom(400, 403, 429, 500, 503)
    .map((status) => () => Response.json({ error: "Not now." }, { status })),
  fc.constantFrom(
    () => new Response("not json"),
    () => {
      throw new TypeError("offline");
    },
  ),
);

/** Evaluates the products, quotients and sums of rem and pixel lengths in a compiled value. */
function pixels(value: string | null): number {
  const sum = (value ?? "0").replaceAll("calc", "").replace(/([\d.]+)rem/g, "($1*16)");
  const plain = sum.replace(/px/g, "");
  if (!/^[\d.()*/+\s-]+$/.test(plain)) throw new Error(`Unknown length ${value}`);
  return Number(new Function(`return (${plain})`)());
}

describe("maintenance feedback", () => {
  // Fix: 7a4e2558 (#332)
  it("stands at least 8px clear of everything above and below it, for every way a maintenance run can end and at every width", async () => {
    let css: Awaited<ReturnType<typeof loadStylesheet>> | undefined;
    await fc.assert(
      fc.asyncProperty(answers, fc.integer({ max: 2_000, min: 320 }), async (answer, width) => {
        cleanup();
        vi.stubGlobal("fetch", async () => answer());
        const { container } = render(
          <MaintenanceIsland canManage workspaceId="workspace" workspaceName="Acme" />,
        );
        fireEvent.click(screen.getByRole("button", { name: "Run maintenance" }));
        await act(() => new Promise(setImmediate));

        const banner = [...container.querySelectorAll('[role="alert"], [role="status"]')].find(
          (element) => element.classList.contains("border"),
        )!;
        expect(banner.textContent).not.toBe("");
        const neighbours = [banner.previousElementSibling, banner.nextElementSibling];
        expect(neighbours[0]).not.toBeNull();
        css ??= await loadStylesheet(
          [...container.querySelectorAll("*"), banner].flatMap(({ classList }) => [...classList]),
        );
        const { value } = css;
        const margin = (element: Element, side: "bottom" | "top") => {
          const logical = `margin-block-${side === "top" ? "start" : "end"}`;
          return pixels(value(element, [`margin-${side}`, logical, "margin-block"], { width }));
        };
        const parent = banner.parentElement!;
        const rowGap =
          value(parent, "display", { width })?.match(/flex|grid/) &&
          value(parent, ["row-gap", "gap"], { width });
        for (const [above, below] of [
          [neighbours[0], banner],
          [banner, neighbours[1]],
        ])
          if (above && below) {
            // Vertical margins of blocks collapse into the larger one.
            const gap = Math.max(margin(above, "bottom"), margin(below, "top"));
            expect(gap + pixels(rowGap || "0")).toBeGreaterThanOrEqual(8);
          }
      }),
      { numRuns: 30 },
    );
  });
});
