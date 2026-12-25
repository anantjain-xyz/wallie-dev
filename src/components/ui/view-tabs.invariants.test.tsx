// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { loadStylesheet, type Stylesheet } from "@/app/stylesheet.fixtures";
import { ViewTab, ViewTabs } from "@/components/ui/view-tabs";

let styles: Stylesheet;
beforeAll(async () => {
  styles = await loadStylesheet();
}, 60_000);

afterEach(cleanup);

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({}) }));

const label = fc.stringMatching(/^[A-Z][a-z]{0,14}( [a-z]{1,8})?$/);

describe("ViewTab", () => {
  // Fix: bc568b50 (#1127)
  it("sets every label and its smaller count on one baseline, on every screen", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(label, { maxLength: 4, minLength: 1 }),
        fc.boolean(),
        fc.nat({ max: 2_000_000 }),
        fc.record({ coarsePointer: fc.boolean(), width: fc.integer({ max: 1600, min: 280 }) }),
        (labels, wrapped, count, screen) => {
          const { container, unmount } = render(
            <ViewTabs aria-label="Views" value={labels[0]!}>
              {labels.map((text, index) => (
                <ViewTab count={count + index} current={index === 0} href={`/${index}`} key={text}>
                  {wrapped ? <span data-label="">{text}</span> : text}
                </ViewTab>
              ))}
            </ViewTabs>,
          );
          const links = [...container.querySelectorAll("a")];
          expect(links).toHaveLength(labels.length);
          links.forEach((link, index) => {
            const digits = (count + index).toLocaleString("en-US");
            const smaller = [...link.querySelectorAll("*")].find(
              (element) => element.textContent === digits,
            )!;
            const row = smaller.parentElement!;
            expect(row.textContent).toBe(`${labels[index]} ${digits}`);
            expect(styles.value(row, "display", screen)).toBe("flex");
            for (const item of [smaller, row.querySelector("[data-label]")]) {
              if (!item) continue;
              const own = styles.value(item, ["align-self", "place-self"], screen);
              expect(own ?? styles.value(row, ["align-items", "place-items"], screen)).toBe(
                "baseline",
              );
            }
          });
          unmount();
        },
      ),
      { numRuns: 30 },
    );
  });
});
