"use client";

import { useEffect, useRef } from "react";

const VIEWPORT_HEIGHT_PROPERTY = "--wallie-visual-viewport-height";
const VIEWPORT_OFFSET_TOP_PROPERTY = "--wallie-visual-viewport-offset-top";
const VIEWPORT_BOTTOM_OFFSET_PROPERTY = "--wallie-visual-viewport-bottom-offset";
const FOCUS_GUTTER = 16;

/**
 * Every element whose style reads one of the properties above. They do not inherit (see their
 * `@property` rules in globals.css), so a phone keyboard or URL bar restyles only these elements
 * and not the whole page. An element that is not listed reads nothing, not even the default.
 *
 * - A Tailwind class that reads a property is covered by the last entry.
 * - A rule in a CSS module covers its element with `:where([data-visual-viewport])`, and the
 *   component sets that attribute.
 * - A class in globals.css needs its own entry. viewport-coordinator.readers.test.ts checks this.
 */
export const VISUAL_VIEWPORT_READERS = [
  ".ui-dialog-content",
  ".ui-dialog-content > header",
  ".ui-dialog-sheet",
  ".ui-dialog-sheet-header",
  ".ui-drawer-content",
  ".ui-toast-viewport",
  ".ui-select-sheet",
  ".ui-multi-select-options",
  ".ui-menu-sheet",
  "[data-radix-popper-content-wrapper]",
  "[data-visual-viewport]",
  '[class*="--wallie-visual-viewport-"]',
];

/** One rule: the values until the page has loaded its scripts, then the ones measured below. */
export const VISUAL_VIEWPORT_CSS = `:where(${VISUAL_VIEWPORT_READERS.join()}){${VIEWPORT_HEIGHT_PROPERTY}:100dvh;${VIEWPORT_OFFSET_TOP_PROPERTY}:0px;${VIEWPORT_BOTTOM_OFFSET_PROPERTY}:0px}`;

function isTextEntryControl(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    (element.matches(
      "input:not([type='checkbox']):not([type='radio']), textarea, [contenteditable='true']",
    ) ||
      element.getAttribute("role") === "textbox")
  );
}

function describedElements(element: HTMLElement) {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/u)
    .filter(Boolean)
    .map((id) => document.getElementById(id))
    .filter((candidate): candidate is HTMLElement => candidate !== null);
}

function verticalScrollContainer(element: HTMLElement) {
  let ancestor = element.parentElement;
  while (ancestor && ancestor !== document.body) {
    const overflowY = window.getComputedStyle(ancestor).overflowY;
    if (/(auto|scroll)/u.test(overflowY) && ancestor.scrollHeight > ancestor.clientHeight) {
      return ancestor;
    }
    ancestor = ancestor.parentElement;
  }
  return null;
}

function keepFocusedContentVisible(viewport: VisualViewport) {
  const focused = document.activeElement;
  if (!isTextEntryControl(focused)) return;

  const focusedRect = focused.getBoundingClientRect();
  const rects = [
    focusedRect,
    ...describedElements(focused).map((element) => element.getBoundingClientRect()),
  ];
  const contentTop = Math.min(...rects.map((rect) => rect.top));
  const contentBottom = Math.max(...rects.map((rect) => rect.bottom));
  const stickyHeaderBottom =
    document.querySelector<HTMLElement>("[data-shell-header]")?.getBoundingClientRect().bottom ?? 0;
  const scrollContainer = verticalScrollContainer(focused);
  const scrollContainerRect = scrollContainer?.getBoundingClientRect();
  const visibleTop = Math.max(
    viewport.offsetTop + FOCUS_GUTTER,
    stickyHeaderBottom + FOCUS_GUTTER,
    (scrollContainerRect?.top ?? 0) + FOCUS_GUTTER,
  );
  const visibleBottom = Math.min(
    viewport.offsetTop + viewport.height - FOCUS_GUTTER,
    (scrollContainerRect?.bottom ?? Number.POSITIVE_INFINITY) - FOCUS_GUTTER,
  );
  const scrollTarget = scrollContainer ?? window;
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);
  const contentHeight = contentBottom - contentTop;
  const focusedHeight = focusedRect.bottom - focusedRect.top;
  const prioritizedTop = contentHeight > visibleHeight ? focusedRect.top : contentTop;
  const prioritizedBottom = contentHeight > visibleHeight ? focusedRect.bottom : contentBottom;
  const prioritizedHeight = prioritizedBottom - prioritizedTop;

  if (prioritizedHeight > visibleHeight || focusedHeight > visibleHeight) {
    if (prioritizedTop !== visibleTop) {
      scrollTarget.scrollBy({ behavior: "instant", top: prioritizedTop - visibleTop });
    }
  } else if (prioritizedBottom > visibleBottom) {
    scrollTarget.scrollBy({ behavior: "instant", top: prioritizedBottom - visibleBottom });
  } else if (prioritizedTop < visibleTop) {
    scrollTarget.scrollBy({ behavior: "instant", top: prioritizedTop - visibleTop });
  }
}

/** Whether a change added or updated text in the focused field's own linked messages. */
function changesDescription(record: MutationRecord, described: readonly HTMLElement[]) {
  if (record.type === "childList" && record.addedNodes.length === 0) return false;
  return described.some(
    (element) =>
      element.contains(record.target) ||
      [...record.addedNodes].some((node) => node.contains(element)),
  );
}

export function ViewportCoordinator() {
  const styleRef = useRef<HTMLStyleElement>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    const rule = styleRef.current?.sheet?.cssRules[0];
    if (!viewport || !rule) return;
    const { style } = rule as CSSStyleRule;
    const activeViewport: VisualViewport = viewport;

    let frame = 0;
    function syncViewport() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        // Each read can lay the page out, so all of them come before the first write.
        const { height, offsetTop } = activeViewport;
        const bottomOffset = Math.max(0, window.innerHeight - offsetTop - height);
        style.setProperty(VIEWPORT_HEIGHT_PROPERTY, `${height}px`);
        style.setProperty(VIEWPORT_OFFSET_TOP_PROPERTY, `${offsetTop}px`);
        style.setProperty(VIEWPORT_BOTTOM_OFFSET_PROPERTY, `${bottomOffset}px`);
        keepFocusedContentVisible(activeViewport);
      });
    }

    syncViewport();
    const validationObserver = new MutationObserver((records) => {
      const focused = document.activeElement;
      if (!isTextEntryControl(focused)) return;
      // Text elsewhere on the page (a relative time, a toast) must not pull a reader who
      // scrolled away back to the field.
      const described = describedElements(focused);
      if (records.some((record) => changesDescription(record, described))) syncViewport();
    });
    validationObserver.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    activeViewport.addEventListener("resize", syncViewport);
    activeViewport.addEventListener("scroll", syncViewport);

    return () => {
      window.cancelAnimationFrame(frame);
      validationObserver.disconnect();
      activeViewport.removeEventListener("resize", syncViewport);
      activeViewport.removeEventListener("scroll", syncViewport);
    };
  }, []);

  return <style ref={styleRef}>{VISUAL_VIEWPORT_CSS}</style>;
}
