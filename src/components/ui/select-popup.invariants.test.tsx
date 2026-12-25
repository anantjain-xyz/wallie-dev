// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SelectPopup } from "./select-popup";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

type Sides = { bottom: number; left: number; right: number; top: number };
type Geometry = {
  align: "end" | "start";
  border: Sides;
  bounds: Sides;
  listHeight: number;
  scroll: { left: number; top: number };
  trigger: Sides;
  viewport: { height: number; offsetTop: number; width: number; windowHeight: number };
};
type Setup = {
  /** Which element, if any, limits the popup: a marked ancestor or the clipping portal target. */
  boundary: "container" | "marked";
  /** Whether the portal target is the containing block of fixed descendants. */
  containingBlock: boolean;
};

const GUTTER = 8;
const NO_SIDES: Sides = { bottom: 0, left: 0, right: 0, top: 0 };

function withRect(element: HTMLElement, { bottom, left, right, top }: Sides) {
  element.getBoundingClientRect = () => new DOMRect(left, top, right - left, bottom - top);
  return element;
}

/** Opens the popup and returns where CSS puts it on screen. */
function openPopup(geometry: Geometry, { boundary, containingBlock }: Setup): Sides {
  const { align, bounds, listHeight, scroll, trigger, viewport } = geometry;
  const border = containingBlock ? geometry.border : NO_SIDES;
  vi.stubGlobal("innerWidth", viewport.width);
  vi.stubGlobal("innerHeight", viewport.windowHeight);
  vi.stubGlobal(
    "visualViewport",
    Object.assign(new EventTarget(), { height: viewport.height, offsetTop: viewport.offsetTop }),
  );

  const container = withRect(document.createElement("div"), bounds);
  for (const side of ["Bottom", "Left", "Right", "Top"] as const) {
    const key = side.toLowerCase() as keyof Sides;
    container.style[`border${side}Style`] = "solid";
    container.style[`border${side}Width`] = `${border[key]}px`;
  }
  if (containingBlock) container.style.transform = "translate(-50%, 0)";
  if (boundary === "container") container.style.overflowY = "auto";
  const scrollLeft = containingBlock ? scroll.left : 0;
  const scrollTop = containingBlock ? scroll.top : 0;
  Object.defineProperties(container, {
    scrollLeft: { value: scrollLeft },
    scrollTop: { value: scrollTop },
  });

  const marked = withRect(document.createElement("div"), bounds);
  if (boundary === "marked") marked.setAttribute("data-select-scroll-boundary", "");
  const anchor = withRect(document.createElement("button"), trigger);
  marked.append(anchor);
  container.append(marked);
  document.body.append(container);

  const ref = createRef<HTMLDivElement>();
  const view = render(
    <SelectPopup align={align} anchor={anchor} container={container} open ref={ref}>
      options
    </SelectPopup>,
  );
  const style = ref.current?.style;
  if (!style) throw new Error("The popup did not render");
  const pixels = (value: string) => (value === "" ? null : Number.parseFloat(value));
  const inset = {
    bottom: pixels(style.bottom),
    left: pixels(style.left),
    right: pixels(style.right),
    top: pixels(style.top),
  };
  const available = pixels(
    style.getPropertyValue("--radix-select-content-available-height"),
  ) as number;
  const width = Math.max(trigger.right - trigger.left, 192);
  view.unmount();
  container.remove();

  // Fixed descendants are placed in the padding box of their containing block and scroll with it;
  // without one, in the window.
  const block: Sides = containingBlock
    ? {
        bottom: bounds.bottom - border.bottom - scrollTop,
        left: bounds.left + border.left - scrollLeft,
        right: bounds.right - border.right - scrollLeft,
        top: bounds.top + border.top - scrollTop,
      }
    : { bottom: viewport.windowHeight, left: 0, right: viewport.width, top: 0 };
  const height = Math.min(listHeight, available);
  const top =
    inset.top === null ? block.bottom - (inset.bottom ?? NaN) - height : block.top + inset.top;
  const left =
    inset.left === null ? block.right - (inset.right ?? NaN) - width : block.left + inset.left;
  return { bottom: top + height, left, right: left + width, top };
}

function px(min: number, max: number) {
  const lowest = Math.ceil(min);
  return fc.integer({ max: Math.max(lowest, Math.floor(max)), min: lowest });
}
const borderWidth = px(0, 6);

/** A dialog with a trigger inside it, on a screen whose keyboard may cover the lower part. */
const geometry: fc.Arbitrary<Geometry> = fc
  .record({ height: px(480, 1100), width: px(360, 1400) })
  .chain((screen) =>
    fc
      .record({
        height: fc.oneof(px(220, screen.height), fc.constant(screen.height)),
        left: px(0, screen.width / 4),
        right: px((screen.width * 3) / 4, screen.width),
        top: px(0, screen.height / 3),
      })
      .chain(({ height, left, right, top }) =>
        fc
          .record({
            boundsBottom: px(Math.min(top + 160, screen.height), screen.height),
            offsetTop: px(0, Math.min(60, screen.height - height)),
            triggerHeight: px(28, 48),
            triggerLeft: px(left + 8, right - 128),
            triggerWidth: px(80, 600),
          })
          .chain((box) =>
            fc.record({
              align: fc.constantFrom("end" as const, "start" as const),
              border: fc.record({
                bottom: borderWidth,
                left: borderWidth,
                right: borderWidth,
                top: borderWidth,
              }),
              bounds: fc.constant({ bottom: box.boundsBottom, left, right, top }),
              // `.ui-select-content` never grows past 22rem.
              listHeight: px(40, 352),
              scroll: fc.record({ left: px(0, 60), top: px(0, 500) }),
              // The trigger may sit anywhere in the dialog, including partly scrolled out of it.
              trigger: px(top - 20, box.boundsBottom - 10).map((triggerTop) => ({
                bottom: triggerTop + box.triggerHeight,
                left: box.triggerLeft,
                right: Math.min(box.triggerLeft + box.triggerWidth, right - 8),
                top: triggerTop,
              })),
              viewport: fc.constant({
                height,
                offsetTop: box.offsetTop,
                width: screen.width,
                windowHeight: screen.height,
              }),
            }),
          ),
      ),
  )
  .filter(({ bounds, viewport }) => {
    const bottom = Math.min(bounds.bottom, viewport.offsetTop + viewport.height);
    return bottom - Math.max(bounds.top, viewport.offsetTop) > GUTTER * 4;
  });

function expectVerticallyInsideVisibleBounds(popup: Sides, { bounds, viewport }: Geometry) {
  expect(popup.top).toBeGreaterThanOrEqual(Math.max(bounds.top, viewport.offsetTop));
  expect(popup.bottom).toBeLessThanOrEqual(
    Math.min(bounds.bottom, viewport.offsetTop + viewport.height) + 0.001,
  );
}

describe("SelectPopup invariants", () => {
  // Fix: 31ef8d1e (#613)
  it("keeps its top and bottom inside its scroll boundary and the visual viewport for every trigger position", () => {
    fc.assert(
      fc.property(geometry, fc.boolean(), (screen, containingBlock) => {
        const popup = openPopup(screen, { boundary: "marked", containingBlock });
        expectVerticallyInsideVisibleBounds(popup, screen);
      }),
      { numRuns: 150 },
    );
  });

  // Fix: 76c75ce2 (#967)
  it("keeps its top and bottom inside every portal container that clips its overflow", () => {
    fc.assert(
      fc.property(geometry, fc.boolean(), (screen, containingBlock) => {
        const popup = openPopup(screen, { boundary: "container", containingBlock });
        expectVerticallyInsideVisibleBounds(popup, screen);
      }),
      { numRuns: 150 },
    );
  });

  // Fix: 76c75ce2 (#967)
  it("lands on the same screen position whatever the borders and scroll offset of its containing block", () => {
    fc.assert(
      fc.property(geometry, (screen) => {
        const inWindow = openPopup(screen, { boundary: "marked", containingBlock: false });
        const inBlock = openPopup(screen, { boundary: "marked", containingBlock: true });
        for (const side of ["bottom", "left", "right", "top"] as const)
          expect(inBlock[side]).toBeCloseTo(inWindow[side], 6);
      }),
      { numRuns: 100 },
    );
  });
});
