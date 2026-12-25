// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  createClassStyler,
  lengthInRem,
  type Screen,
  type Styles,
} from "./compiled-classes.fixtures";
import { PageHeader } from "./page-shell";

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
beforeAll(async () => {
  styleOf = await createClassStyler();
});
afterEach(cleanup);

/** One-line widths, in rem, of what a page puts into each header slot. */
type SlotWidths = {
  actions: number | null;
  description: number | null;
  eyebrow: number | null;
  title: number;
};
type Placed = { row: number; width: number };
type Item = { element: Element; natural: number; styles: Styles };

const slotAttribute = "data-slot-width";
const slot = (name: string, width: number | null) =>
  width === null ? undefined : <span {...{ [slotAttribute]: width }} data-slot={name} />;

/** Lays the header's children out by the flex-wrap or grid rules their compiled styles declare. */
function layOut(header: Element, screen: Screen, container: number) {
  const styles = styleOf(header.className, screen);
  const gap = lengthInRem(styles["column-gap"]) ?? 0;
  const items: Item[] = [];
  (function flatten(parent: Element) {
    for (const element of parent.children) {
      const own = styleOf(element.className, screen);
      if (own.display === "contents") flatten(element);
      else {
        const slots = [...element.querySelectorAll(`[${slotAttribute}]`)];
        const natural = Math.max(...slots.map((part) => Number(part.getAttribute(slotAttribute))));
        items.push({ element, natural, styles: own });
      }
    }
  })(header);
  const order = (item: Item) => Number(item.styles.order ?? 0);
  items.sort((first, second) => order(first) - order(second));

  const placed = new Map<string, Placed>();
  const place = (item: Item, position: Placed) => {
    for (const part of item.element.querySelectorAll("[data-slot]"))
      placed.set(part.getAttribute("data-slot") ?? "", position);
  };

  if (styles.display === "grid") {
    const template = styles["grid-template-columns"] ?? "minmax(0, 1fr)";
    const autoColumn = /\sauto$/.test(template);
    const columns = autoColumn ? 2 : 1;
    const cells = items.map((item) => ({ item, column: 0, row: 0, span: 1 }));
    let [row, column] = [0, 0];
    for (const cell of cells) {
      const span = Number(cell.item.styles["grid-column"]?.match(/^span (\d)/)?.[1] ?? 1);
      cell.span = Math.min(span, columns);
      if (column + cell.span > columns) [row, column] = [row + 1, 0];
      Object.assign(cell, { column, row });
      column += cell.span;
    }
    const inAuto = cells.filter((cell) => autoColumn && cell.span === 1 && cell.column === 1);
    const auto = Math.min(container - gap, Math.max(0, ...inAuto.map((cell) => cell.item.natural)));
    for (const cell of cells) {
      const first = autoColumn ? container - gap - auto : container;
      const width = cell.span === columns ? container : cell.column === 1 ? auto : first;
      place(cell.item, { row: cell.row, width });
    }
    return { placed, rows: cells.length ? Math.max(...cells.map((cell) => cell.row)) + 1 : 0 };
  }

  expect(styles).toMatchObject({ display: "flex", "flex-wrap": "wrap" });
  const lines: { basis: number; grow: number; item: Item }[][] = [];
  for (const item of items) {
    const flex = item.styles.flex?.match(/^(\d) \d (.+)$/);
    const declared = item.styles["flex-basis"] ?? flex?.[2];
    const basis =
      declared === "100%"
        ? container
        : (lengthInRem(declared) ?? Math.min(item.natural, container));
    const line = lines.at(-1);
    const used = line?.reduce((sum, entry) => sum + entry.basis + gap, 0) ?? Infinity;
    const entry = { basis, grow: Number(flex?.[1] ?? 0), item };
    if (line && used + basis <= container) line.push(entry);
    else lines.push([entry]);
  }
  lines.forEach((line, row) => {
    const free =
      container - line.reduce((sum, entry) => sum + entry.basis, gap * (line.length - 1));
    const grow = line.reduce((sum, entry) => sum + entry.grow, 0);
    for (const entry of line)
      place(entry.item, { row, width: entry.basis + (grow ? (free * entry.grow) / grow : 0) });
  });
  return { placed, rows: lines.length };
}

function headerLayout(
  widths: SlotWidths,
  options: { actionsRightOnDesktop: boolean; titleAsChild: boolean },
  widthRem: number,
) {
  cleanup();
  const { container: root, unmount } = render(
    <PageHeader
      {...options}
      actions={slot("actions", widths.actions)}
      description={slot("description", widths.description)}
      eyebrow={slot("eyebrow", widths.eyebrow)}
      title={slot("title", widths.title)}
    />,
  );
  const header = root.querySelector("header");
  if (!header) throw new Error("PageHeader rendered no header");
  // PageContainer: 1rem side padding on phones, 2rem from sm, 1080px at most.
  const container = Math.min(widthRem, 67.5) - (widthRem < 40 ? 2 : 4);
  const result = layOut(header, { coarsePointer: false, widthRem }, container);
  unmount();
  return { ...result, container };
}

/** Tenths of a rem, drawn evenly over the range. */
const width = (min: number, max: number) =>
  fc.integer({ max: max * 10, min: min * 10 }).map((tenths) => tenths / 10);
const optionalText = fc.option(width(1, 200), { nil: null });
const titleWidth = fc.oneof(width(1, 30), width(30, 400));
const phoneWidth = width(20, 39.9);
const desktopWidth = width(40, 160);
const text = { description: optionalText, eyebrow: optionalText, title: titleWidth };

describe("PageHeader invariants", () => {
  // Fix: a503f74d (#350)
  it("keeps right-pinned actions beside the title for every title length from sm up", () => {
    fc.assert(
      fc.property(
        fc.record({ ...text, actions: width(1, 24) }),
        fc.boolean(),
        desktopWidth,
        (widths, titleAsChild, widthRem) => {
          const { container, placed } = headerLayout(
            widths,
            { actionsRightOnDesktop: true, titleAsChild },
            widthRem,
          );
          const [title, actions] = [placed.get("title"), placed.get("actions")];
          expect(actions?.row).toBe(title?.row);
          expect(actions?.width).toBeCloseTo(widths.actions);
          expect((title?.width ?? 0) + (actions?.width ?? 0)).toBeLessThanOrEqual(container);
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: b5a67aa6 (#413)
  it("never lets actions of any width squeeze the title below 8rem on phones", () => {
    fc.assert(
      fc.property(
        fc.record({ ...text, actions: width(0, 40) }),
        fc.record({ actionsRightOnDesktop: fc.boolean(), titleAsChild: fc.boolean() }),
        phoneWidth,
        (widths, options, widthRem) => {
          const { placed } = headerLayout(widths, options, widthRem);
          expect(placed.get("title")?.width).toBeGreaterThanOrEqual(8);
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 82b44b53 (#1049)
  it("adds no row on phones for an actions slot with nothing visible, whatever the other slots hold", () => {
    fc.assert(
      fc.property(
        fc.record(text),
        fc.record({ actionsRightOnDesktop: fc.boolean(), titleAsChild: fc.boolean() }),
        phoneWidth,
        (widths, options, widthRem) => {
          const hidden = headerLayout({ ...widths, actions: 0 }, options, widthRem);
          const without = headerLayout({ ...widths, actions: null }, options, widthRem);
          expect(hidden.rows).toBe(without.rows);
        },
      ),
      { numRuns: 60 },
    );
  });
});
