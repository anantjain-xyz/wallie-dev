// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { SessionLedgerRow } from "./session-ledger-row";
import { SessionsLedger } from "./session-row-actions";
import { anyListedSession, LISTED_AT } from "./session-list-item.fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));
setUpOverlayDom();

/** The sessions table turns into stacked rows, without a number column, at 53rem and below. */
const TABLE_FROM = 53 * 16 + 1;

describe("the title of a session in the wide sessions table", () => {
  // Fix: dc9311d8 (#347)
  it("wraps onto at least two lines and shares its first baseline with the session number at every table width above 53rem", async () => {
    const show = (
      session: Parameters<typeof SessionLedgerRow>[0]["session"],
      readOnly: boolean,
    ) => {
      cleanup();
      return render(
        <OverlayProvider>
          <SessionsLedger>
            <SessionLedgerRow
              initialNow={LISTED_AT}
              readOnly={readOnly}
              scope="all"
              session={session}
              workspaceSlug="acme"
            />
          </SessionsLedger>
        </OverlayProvider>,
      ).container;
    };
    const [sample] = fc.sample(anyListedSession, 1);
    const elements = [...show(sample!, false).querySelectorAll("*")];
    const css = await loadStylesheet(elements.flatMap(({ classList }) => [...classList]));
    fc.assert(
      fc.property(
        anyListedSession,
        fc.boolean(),
        fc.oneof(fc.constant(TABLE_FROM), fc.integer({ max: 2_600, min: TABLE_FROM })),
        fc.nat({ max: 600 }),
        (session, readOnly, table, beside) => {
          const row = show(session, readOnly);
          const link = row.querySelector(`a[href^="/w/acme/sessions/${session.number}"]`)!;
          const number = [...row.querySelectorAll("span")].find(
            ({ textContent }) => textContent === `#${session.number}`,
          )!;
          const screen = { containers: { "sessions-ledger": table }, width: table + beside };
          const read = (element: Element, prop: string) => css.value(element, prop, screen);

          const clamp = read(link, "-webkit-line-clamp");
          if (clamp !== null && clamp !== "none") expect(Number(clamp)).toBeGreaterThanOrEqual(2);
          let element = link;
          for (; !element.contains(number); element = element.parentElement!) {
            expect(read(element, "white-space") ?? "normal").toBe("normal");
            // A clipping box holds two lines, less the pixel that hides a third line's top edge.
            const limit = read(element, "max-height")?.match(/^calc\(([\d.]+)em \* (\d+) - 1px\)$/);
            if (limit) {
              expect(Number(limit[1])).toBe(Number(read(element, "line-height")));
              expect(Number(limit[2])).toBeGreaterThanOrEqual(2);
            } else expect(read(element, "max-height") ?? "inherit").toBe("inherit");
          }
          expect(["flex", "grid"]).toContain(read(element, "display"));
          for (const child of [number, element.children[1]!])
            expect(read(child, "align-self") ?? read(element, "align-items")).toBe("baseline");
        },
      ),
      { numRuns: 25 },
    );
  });
});
