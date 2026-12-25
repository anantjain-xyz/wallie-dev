// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { RankedBars } from "./marks";

afterEach(cleanup);

const count = fc.nat({ max: 5_000 });
const row = fc.record(
  {
    label: fc.string({ minLength: 1, maxLength: 30 }),
    note: fc.constantFrom("of 58", "13 not merged yet"),
    previous: count,
    value: count,
  },
  { requiredKeys: ["label", "value"] },
);

describe("RankedBars invariants", () => {
  // Fix: 5b040f51 (#1069)
  it("keeps all its screen-reader text inside whatever scrolling wrapper holds the bars", () => {
    fc.assert(
      fc.property(
        fc.array(row, { maxLength: 6 }),
        fc.boolean(),
        fc.constantFrom(undefined, "min-w-[640px]"),
        (rows, showHeader, className) => {
          const { getByTestId, unmount } = render(
            <div className="overflow-x-auto" data-testid="scroller">
              <RankedBars
                className={className}
                label="Failed runs by stage"
                rows={rows}
                showHeader={showHeader}
              />
            </div>,
          );
          const scroller = getByTestId("scroller");
          const hidden = [...scroller.querySelectorAll(".sr-only")];
          // `sr-only` is absolute, so it is laid out against its nearest positioned ancestor.
          const escaping = hidden.filter((element) => {
            const container = element.parentElement?.closest(
              ".relative, .absolute, .fixed, .sticky, .sr-only",
            );
            return !container || !scroller.contains(container);
          });
          const escapingMarkup = escaping.map((element) => element.outerHTML);
          unmount();
          expect(hidden.length).toBeGreaterThan(0);
          expect(escapingMarkup).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );
  });
});
