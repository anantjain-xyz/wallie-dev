"use client";

import { useMemo, type RefObject } from "react";

import { useRegisterShortcuts } from "@/components/app-shell/workspace-shortcuts-context";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";

/** Marks one navigable row inside a list that uses `useListKeyboardNavigation`. */
const ROW_SELECTOR = "[data-list-nav-row]";
/** Marks the element inside a row that receives focus (usually its primary link). */
const TARGET_SELECTOR = "[data-list-nav-target]";

/**
 * Index of the row to move to, or `null` when the move would leave the list.
 * With no current row (`-1`) either direction starts at the first row.
 */
export function adjacentListIndex(current: number, count: number, direction: 1 | -1) {
  if (count <= 0) return null;
  if (current < 0 || current >= count) return 0;
  const next = current + direction;
  return next < 0 || next >= count ? null : next;
}

/** Moves focus to the next or previous row target inside `container`. */
export function moveListFocus(container: HTMLElement | null, direction: 1 | -1) {
  if (!container) return false;
  // Rows without a focus target (for example a title being edited) are skipped.
  const rows = Array.from(container.querySelectorAll<HTMLElement>(ROW_SELECTOR)).filter(
    (row) => row.querySelector(TARGET_SELECTOR) !== null,
  );
  const active = document.activeElement;
  const currentRow =
    active instanceof Element && container.contains(active) ? active.closest(ROW_SELECTOR) : null;
  const current = currentRow ? rows.indexOf(currentRow as HTMLElement) : -1;
  const nextIndex = adjacentListIndex(current, rows.length, direction);
  if (nextIndex === null) return false;
  const row = rows[nextIndex];
  const target = row?.querySelector<HTMLElement>(TARGET_SELECTOR);
  if (!row || !target) return false;
  target.focus({ preventScroll: true });
  row.scrollIntoView?.({ block: "nearest" });
  return true;
}

/**
 * Registers `J`/`K` page shortcuts that move focus between the rows of a list.
 * Rows are read from the DOM on each key press, so unmounted or hidden rows are
 * never visited. Register only while the list is rendered: the shortcuts are
 * listed under "On this page" for as long as the calling component is mounted.
 */
export function useListKeyboardNavigation({
  containerRef,
  labels,
  sourceId,
}: {
  containerRef: RefObject<HTMLElement | null>;
  labels: { next: string; previous: string };
  sourceId: string;
}) {
  const { next, previous } = labels;
  const shortcuts = useMemo<RegisteredShortcut[]>(
    () => [
      {
        ariaKeyShortcuts: "j",
        id: `${sourceId}-next`,
        keys: ["J"],
        label: next,
        onTrigger: () => {
          moveListFocus(containerRef.current, 1);
        },
        section: "page",
        sequence: ["j"],
      },
      {
        ariaKeyShortcuts: "k",
        id: `${sourceId}-previous`,
        keys: ["K"],
        label: previous,
        onTrigger: () => {
          moveListFocus(containerRef.current, -1);
        },
        section: "page",
        sequence: ["k"],
      },
    ],
    [containerRef, next, previous, sourceId],
  );
  useRegisterShortcuts(sourceId, shortcuts);
}
