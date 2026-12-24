// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { ActionMenu } from "./action-menu";
import { DropdownMenuItem } from "./dropdown-menu";
import {
  exposedElements,
  newlyHidden,
  pageAround,
  renderInPage,
  setUpOverlayDom,
} from "./overlay-dom.fixtures";

setUpOverlayDom();

describe("ActionMenu invariants", () => {
  // Fix: 191fa434 (#387)
  it("leaves every element of the page exposed and scrollable while any action menu is open", () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { maxLength: 6 }),
        fc.constantFrom("popover" as const, "sheet" as const, undefined),
        fc.constantFrom("Enter", " ", "ArrowDown"),
        pageAround,
        (itemsDisabled, presentation, openKey, page) => {
          const view = renderInPage(
            <ActionMenu label="Row actions" presentation={presentation}>
              {itemsDisabled.map((disabled, index) => (
                <DropdownMenuItem disabled={disabled} key={index}>
                  Action {index}
                </DropdownMenuItem>
              ))}
            </ActionMenu>,
            page,
          );
          const exposed = exposedElements();
          const trigger = screen.getByRole("button", { name: "Row actions" });
          fireEvent.keyDown(trigger, { key: openKey });

          expect(screen.getByRole("menu", { name: "Row actions" })).toBeTruthy();
          expect(newlyHidden(exposed)).toEqual([]);
          expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
          view.unmount();
        },
      ),
      { numRuns: 20 },
    );
  });
});
