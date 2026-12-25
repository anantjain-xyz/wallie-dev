// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import {
  exposedElements,
  newlyHidden,
  pageAround,
  renderInPage,
  setUpOverlayDom,
} from "./overlay-dom.fixtures";

setUpOverlayDom();

const entries = fc.array(fc.constantFrom("item", "disabled", "label", "separator"), {
  maxLength: 8,
});

describe("DropdownMenu invariants", () => {
  // Fix: 6d759b39 (#393)
  it("leaves every element of the page exposed and scrollable while any dropdown menu is open", () => {
    fc.assert(
      fc.property(
        entries,
        fc.constantFrom("popover" as const, "sheet" as const),
        pageAround,
        (kinds, presentation, page) => {
          const view = renderInPage(
            <DropdownMenu>
              <DropdownMenuTrigger>Options</DropdownMenuTrigger>
              <DropdownMenuContent label="Options" presentation={presentation}>
                {kinds.map((kind, index) => {
                  if (kind === "separator") return <DropdownMenuSeparator key={index} />;
                  if (kind === "label")
                    return <DropdownMenuLabel key={index}>Group {index}</DropdownMenuLabel>;
                  return (
                    <DropdownMenuItem disabled={kind === "disabled"} key={index}>
                      Item {index}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>,
            page,
          );
          const exposed = exposedElements();
          fireEvent.keyDown(screen.getByRole("button", { name: "Options" }), { key: "Enter" });

          expect(screen.getByRole("menu", { name: "Options" })).toBeTruthy();
          expect(newlyHidden(exposed)).toEqual([]);
          expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
          view.unmount();
        },
      ),
      { numRuns: 20 },
    );
  });
});
