"use client";

import { cloneElement, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { flushSync } from "react-dom";

const DEFAULT_VISIBLE_ROWS = 10;
const OVERSCAN_ROWS = 20;
/** The window moves in steps, so most scroll events change nothing. */
const STEP_ROWS = 10;
const ROW_HEIGHT_PROPERTY = "--select-row-height";

type OptionPosition = { "aria-posinset"?: number; "aria-setsize"?: number };

function rowsAround(firstVisible: number, visibleRows: number) {
  const from = Math.max(0, Math.floor((firstVisible - OVERSCAN_ROWS) / STEP_ROWS) * STEP_ROWS);
  return { from, to: firstVisible + visibleRows + OVERSCAN_ROWS + STEP_ROWS };
}

function measureRowHeight(list: HTMLElement) {
  const row = list.querySelector('[role="option"]');
  // The computed height ignores the scale of the opening animation and keeps fractions.
  const height = row ? Number.parseFloat(getComputedStyle(row).height) : 0;
  if (height > 0) list.style.setProperty(ROW_HEIGHT_PROPERTY, `${height}px`);
}

/**
 * Mounts only the options near the visible part of a long listbox; empty blocks keep the scroll
 * height of the rest. Every row must have the same height, so options that wrap or carry a
 * description cannot be windowed. The active option stays mounted wherever the list is scrolled,
 * because it holds focus.
 *
 * Short lists render through this component too, with `enabled` off: if the options change while
 * the list is open, React then keeps the rows, and the focus, when windowing turns on or off.
 */
export function SelectOptionWindow({
  activeIndex,
  children: options,
  enabled,
}: {
  activeIndex: number;
  children: readonly ReactElement<OptionPosition>[];
  enabled: boolean;
}) {
  const startRef = useRef<HTMLDivElement | null>(null);
  const [range, setRange] = useState(() =>
    // The popup opens with the selected option on its last visible row.
    rowsAround(Math.max(0, activeIndex + 1 - DEFAULT_VISIBLE_ROWS), DEFAULT_VISIBLE_ROWS),
  );

  useLayoutEffect(() => {
    const list = startRef.current?.parentElement;
    if (!enabled || !list) return;

    // A CSS variable, not state: it must be set before the popup scrolls to the selected option,
    // which happens in a layout effect of the parent.
    measureRowHeight(list);

    function update() {
      if (!list) return;
      const rowHeight = Number.parseFloat(list.style.getPropertyValue(ROW_HEIGHT_PROPERTY)) || 36;
      const next = rowsAround(
        Math.floor(list.scrollTop / rowHeight),
        Math.ceil(list.clientHeight / rowHeight) || DEFAULT_VISIBLE_ROWS,
      );
      setRange((current) =>
        current.from === next.from && current.to === next.to ? current : next,
      );
    }
    // Scroll and resize callbacks run before the frame is painted; a synchronous render leaves no
    // blank rows. The first resize callback comes right after mounting, which also covers a list
    // that grows long while it is open and already scrolled.
    const onScroll = () => flushSync(update);
    const onResize = () => {
      measureRowHeight(list);
      flushSync(update);
    };
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    list.addEventListener("scroll", onScroll);
    resizeObserver?.observe(list);
    // Rows are taller in narrow windows, while the list itself can keep its size.
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      list.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
    };
  }, [enabled]);

  if (!enabled) return options;

  const to = Math.min(range.to, options.length);
  const from = Math.min(range.from, to);
  const mounted = Array.from({ length: to - from }, (_, offset) => from + offset);
  if (activeIndex >= to) mounted.push(activeIndex);
  else if (activeIndex >= 0 && activeIndex < from) mounted.unshift(activeIndex);

  // Keyed by position, so scrolling never moves (and so never blurs) the active option.
  const skipped = (start: number, end: number) => (
    <div
      aria-hidden="true"
      key={`skipped:${start}`}
      ref={start === 0 ? startRef : undefined}
      style={{
        height: `calc(var(${ROW_HEIGHT_PROPERTY}, 2.25rem) * ${end - start})`,
        // After a long jump only this block is on screen; the browser must not scroll along with
        // it when the rows take its place.
        overflowAnchor: "none",
        // The reduced-motion rule gives every element a short transition, which would draw one
        // frame with the old height.
        transitionProperty: "none",
      }}
    />
  );
  let next = mounted[0] ?? 0;
  const rows = [skipped(0, next)];
  for (const index of mounted) {
    const option = options[index];
    if (!option) continue;
    if (index > next) rows.push(skipped(next, index));
    rows.push(cloneElement(option, { "aria-posinset": index + 1, "aria-setsize": options.length }));
    next = index + 1;
  }
  if (next < options.length) rows.push(skipped(next, options.length));
  return rows;
}
