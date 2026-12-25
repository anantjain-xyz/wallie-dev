// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";

afterEach(cleanup);

const LANDMARK =
  "aside, main, nav, search, header, footer, section[aria-label], section[aria-labelledby], form[aria-label], form[aria-labelledby], [role=banner], [role=complementary], [role=contentinfo], [role=form], [role=main], [role=navigation], [role=region], [role=search]";
/** Landmarks that ARIA wants at the top level of a page, apart from a page-wide header or footer. */
const TOP_LEVEL =
  "aside, main, [role=banner], [role=complementary], [role=contentinfo], [role=main]";
const DECORATIVE = "[aria-hidden=true], [role=img], [role=presentation], svg, figure";

const name = (element: Element) => `${element.tagName.toLowerCase()}.${element.className}`;

describe("the landing page's product mockups", () => {
  // Fix: 6c6b7883 (#242)
  it("never put a landmark in a picture or a complementary landmark inside another, whatever was clicked in the tour", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { maxLength: 8 }), (clicks) => {
        const { container } = render(<LandingPage />);
        const check = () => {
          const landmarks = [...container.querySelectorAll(LANDMARK)];
          expect(landmarks.length).toBeGreaterThan(5);
          expect(landmarks.filter((element) => element.closest(DECORATIVE)).map(name)).toEqual([]);
          expect(
            [...container.querySelectorAll(TOP_LEVEL)]
              .filter((element) => element.parentElement?.closest(LANDMARK))
              .map(name),
          ).toEqual([]);
        };
        check();
        for (const click of clicks) {
          const buttons = [...container.querySelectorAll("button")].filter(
            (button) => !button.closest("[hidden]"),
          );
          fireEvent.click(buttons[click % buttons.length]!);
          check();
        }
        cleanup();
      }),
      { numRuns: 15 },
    );
  });
});
