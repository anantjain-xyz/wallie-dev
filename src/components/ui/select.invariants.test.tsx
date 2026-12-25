// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
  exposedElements,
  newlyHidden,
  pageAround,
  renderInPage,
  setUpOverlayDom,
} from "./overlay-dom.fixtures";
import { Select, SelectContent, SelectField, SelectItem, SelectTrigger } from "./select";

setUpOverlayDom();

const optionList = fc
  .array(fc.record({ disabled: fc.boolean(), label: fc.constantFrom("Alpha", "beta", "Gamma") }), {
    maxLength: 7,
    minLength: 1,
  })
  .map((options) =>
    options.map((option, index) => ({
      ...option,
      label: `${option.label} ${index}`,
      value: `option-${index}`,
    })),
  );
type Options = { disabled: boolean; label: string; value: string }[];

const control = (kind: "field" | "select", options: Options, value?: string) =>
  kind === "field" ? (
    <SelectField label="Repository" options={options} value={value} />
  ) : (
    <Select value={value}>
      <SelectTrigger accessibleLabel="Repository" fallbackLabel="None" />
      <SelectContent>
        {options.map((option) => (
          <SelectItem disabled={option.disabled} key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
const kind = fc.constantFrom("field" as const, "select" as const);
const trigger = () => screen.getByRole("combobox", { name: /^Repository/ });

describe("Select invariants", () => {
  // Fix: 6d759b39 (#393)
  it("leaves every element of the page exposed and scrollable while any select is open", () => {
    fc.assert(
      fc.property(kind, optionList, pageAround, (variant, options, page) => {
        const view = renderInPage(control(variant, options), page);
        const exposed = exposedElements();
        fireEvent.click(trigger());

        expect(screen.getByRole("listbox")).toBeTruthy();
        expect(newlyHidden(exposed)).toEqual([]);
        expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
        view.unmount();
      }),
      { numRuns: 20 },
    );
  });

  // Fix: e1b040d8 (#447)
  it("never lets the browser scroll the page to an option, for every key sequence", () => {
    const keys = fc.array(
      fc.constantFrom("ArrowDown", "ArrowUp", "Home", "End", "a", "b", "g", "Enter", "Escape"),
      { maxLength: 10 },
    );
    fc.assert(
      fc.property(kind, optionList, keys, (variant, options, sequence) => {
        cleanup();
        const pageScrolls: string[] = [];
        const nativeFocus = HTMLElement.prototype.focus;
        // A browser scrolls every ancestor of a focused element unless told not to.
        const focus = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
          this: HTMLElement,
          focusOptions,
        ) {
          if (this.getAttribute("role") === "option") {
            if (!focusOptions?.preventScroll) pageScrolls.push(`focus ${this.textContent}`);
          }
          nativeFocus.call(this, focusOptions);
        });
        const scroll = vi
          .spyOn(HTMLElement.prototype, "scrollIntoView")
          .mockImplementation(function (this: HTMLElement) {
            pageScrolls.push(`scrollIntoView ${this.textContent}`);
          });

        const view = render(<div>{control(variant, options)}</div>);
        fireEvent.click(trigger());
        for (const key of sequence)
          fireEvent.keyDown(document.activeElement ?? document.body, { key });
        view.unmount();
        focus.mockRestore();
        scroll.mockRestore();

        expect(pageScrolls).toEqual([]);
      }),
      { numRuns: 30 },
    );
  });

  // Fix: a38e7ac1 (#924)
  it("never shows a saved value that no option matches", () => {
    const staleValue = fc.oneof(
      fc.uuid(),
      fc.stringMatching(/^[a-z]{3}_[0-9]{4,12}$/),
      fc.stringMatching(/^[a-z]+-[a-z]+\/[a-z]+$/),
    );
    fc.assert(
      fc.property(kind, optionList, staleValue, (variant, options, value) => {
        cleanup();
        const view = render(control(variant, options, value));
        const text = trigger().textContent ?? "";
        view.unmount();

        expect(text).not.toContain(value);
        expect(text.trim()).not.toBe("");
      }),
      { numRuns: 40 },
    );
  });
});
