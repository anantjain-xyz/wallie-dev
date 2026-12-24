"use client";

import {
  useLayoutEffect,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { GlassPane } from "@/components/ui/glass";
import { useModalOverlayContainer, useOverlayContainer } from "@/components/ui/portal-root";
import { cn } from "@/lib/utils";

export const SELECT_FIT_CONTENT_CLASS =
  "w-max min-w-[max(12rem,var(--radix-select-trigger-width))] max-w-[min(24rem,var(--radix-select-content-available-width,100vw),calc(100vw-(var(--overlay-gutter-inline)*2)))]";

function isNonNoneCss(value: string) {
  return Boolean(value) && value !== "none";
}

/** Viewport offset when the portal target is a `position: fixed` containing block. */
function portalFixedContainingBlock(container: HTMLElement) {
  const style = getComputedStyle(container);
  const willChangeTokens = style.willChange.split(",").map((token) => token.trim());
  const createsContainingBlock =
    isNonNoneCss(style.transform) ||
    isNonNoneCss(style.filter) ||
    isNonNoneCss(style.backdropFilter) ||
    isNonNoneCss(style.perspective) ||
    style.contain === "paint" ||
    style.contain === "layout" ||
    style.contain === "strict" ||
    style.contain === "content" ||
    willChangeTokens.includes("transform") ||
    willChangeTokens.includes("filter") ||
    willChangeTokens.includes("perspective");

  if (!createsContainingBlock) {
    return { bottom: window.innerHeight, left: 0, right: window.innerWidth, top: 0 };
  }

  // Fixed descendants are laid out against the padding box and scroll with the container.
  const rect = container.getBoundingClientRect();
  const border = (width: string) => Number.parseFloat(width) || 0;
  return {
    bottom: rect.bottom - border(style.borderBottomWidth) - container.scrollTop,
    left: rect.left + border(style.borderLeftWidth) - container.scrollLeft,
    right: rect.right - border(style.borderRightWidth) - container.scrollLeft,
    top: rect.top + border(style.borderTopWidth) - container.scrollTop,
  };
}

/** A portal target that clips its overflow (a scrolling dialog) bounds the popup like a scroll boundary. */
function clipsBlockOverflow(container: HTMLElement) {
  if (container === document.body) return false;
  const overflowY = getComputedStyle(container).overflowY;
  return Boolean(overflowY) && overflowY !== "visible";
}

export function scrollSelectOptionIntoView(listbox: HTMLElement, option: HTMLElement) {
  // The pane itself never scrolls (its glass reaches past its edge); the list inside does.
  const list = option.closest<HTMLElement>(".ui-popup-list") ?? listbox;
  const top =
    option.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  const bottom = top + option.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = Math.max(0, top);
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

/** Marks the phone-sheet backdrop so outside-press handlers can leave dismissal to its click. */
export const SELECT_SHEET_BACKDROP_SELECTOR = "[data-select-sheet-backdrop]";

export type SelectPopupSheet = {
  onDismiss: () => void;
  title?: string;
};

export function SelectPopup({
  align = "start",
  anchor,
  children,
  className,
  container: containerOverride,
  open,
  ref,
  sheet,
  ...props
}: Omit<ComponentPropsWithoutRef<"div">, "style"> & {
  align?: "start" | "end";
  anchor: HTMLElement | null;
  container?: HTMLElement | null;
  open: boolean;
  ref: RefObject<HTMLDivElement | null>;
  /**
   * Below `sm` the popup docks to the bottom of the visual viewport as a sheet: backdrop, grab
   * handle and `title` row (both decorative; the popup keeps its own accessible name), 48px rows.
   * At `sm` and up, and inside a centred dialog, it stays the anchored popover.
   */
  sheet?: SelectPopupSheet;
}) {
  const overlayContainer = useOverlayContainer();
  const modalContainer = useModalOverlayContainer();
  const container =
    containerOverride ??
    modalContainer ??
    anchor?.closest<HTMLElement>('[aria-modal="true"]') ??
    overlayContainer ??
    (typeof document !== "undefined" ? document.body : null);
  const [position, setPosition] = useState<CSSProperties>({});

  useLayoutEffect(() => {
    if (!open) return;
    const listbox = ref.current;
    if (!anchor || !listbox || !container) return;
    const scrollBoundary =
      anchor.closest<HTMLElement>("[data-select-scroll-boundary]") ??
      (clipsBlockOverflow(container) ? container : null);
    // Dialogs shrink to the visual viewport above an on-screen keyboard, so their popups do too.
    const keepsToVisualViewport = Boolean(scrollBoundary) || container === modalContainer;

    function place() {
      if (!anchor || !listbox || !container) return;
      const rect = anchor.getBoundingClientRect();
      const origin = portalFixedContainingBlock(container);
      const gutter = 8;
      const sideOffset = 6;
      const boundaryRect = scrollBoundary?.getBoundingClientRect();
      const viewport = keepsToVisualViewport ? window.visualViewport : null;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
      const boundaryTop = Math.max(boundaryRect?.top ?? 0, viewportTop) + gutter;
      const boundaryBottom =
        Math.min(boundaryRect?.bottom ?? window.innerHeight, viewportBottom) - gutter;
      const boundaryHeight = Math.max(0, boundaryBottom - boundaryTop);
      const spaceBelow = boundaryBottom - rect.bottom - sideOffset;
      const spaceAbove = rect.top - sideOffset - boundaryTop;
      const placeAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
      const overlayTrigger =
        Boolean(boundaryRect) &&
        (rect.top < boundaryTop ||
          rect.bottom > boundaryBottom ||
          Math.max(spaceAbove, spaceBelow) < Math.min(96, boundaryHeight));
      const availableHeight = overlayTrigger
        ? boundaryHeight
        : Math.max(placeAbove ? spaceAbove : spaceBelow, boundaryRect ? 0 : 96);

      listbox.style.setProperty("--radix-select-trigger-width", `${rect.width}px`);
      listbox.style.removeProperty("--radix-select-content-available-width");

      // The layout width: the opening animation scales the rendered box. Rounded up, because a
      // fraction of a pixel too little clips the longest label.
      const measuredWidth =
        listbox.offsetWidth > 0 ? listbox.offsetWidth + 1 : listbox.getBoundingClientRect().width;
      const preferredWidth = measuredWidth > 0 ? measuredWidth : Math.max(rect.width, 192);
      const maxViewportWidth = Math.max(window.innerWidth - gutter * 2, 0);
      const spaceRight = window.innerWidth - rect.left - gutter;
      const spaceLeft = rect.right - gutter;
      const alignEnd =
        align === "end"
          ? !(spaceLeft < preferredWidth && spaceRight > spaceLeft)
          : spaceRight < preferredWidth && spaceLeft > spaceRight;
      const fitsAligned = alignEnd ? spaceLeft >= preferredWidth : spaceRight >= preferredWidth;
      const clampedLeft = Math.max(
        gutter,
        Math.min(
          rect.left,
          window.innerWidth - gutter - Math.min(preferredWidth, maxViewportWidth),
        ),
      );
      const availableWidth = fitsAligned
        ? Math.max(alignEnd ? spaceLeft : spaceRight, rect.width)
        : Math.max(maxViewportWidth, rect.width);

      listbox.style.setProperty("--radix-select-content-available-width", `${availableWidth}px`);
      listbox.style.setProperty("--radix-select-content-available-height", `${availableHeight}px`);
      listbox.style.setProperty(
        "--radix-select-content-transform-origin",
        `${placeAbove && !overlayTrigger ? "bottom" : "top"} ${alignEnd ? "right" : "left"}`,
      );
      setPosition({
        bottom: placeAbove && !overlayTrigger ? origin.bottom - rect.top + sideOffset : undefined,
        left: !fitsAligned
          ? clampedLeft - origin.left
          : alignEnd
            ? undefined
            : rect.left - origin.left,
        position: "fixed",
        right: fitsAligned && alignEnd ? origin.right - rect.right : undefined,
        top: overlayTrigger
          ? boundaryTop - origin.top
          : placeAbove
            ? undefined
            : rect.bottom + sideOffset - origin.top,
      });
    }

    place();
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (scrollBoundary) resizeObserver?.observe(scrollBoundary);
    resizeObserver?.observe(anchor);
    resizeObserver?.observe(listbox);
    const viewport = keepsToVisualViewport ? window.visualViewport : null;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resizeObserver?.disconnect();
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [align, anchor, container, modalContainer, open, ref]);

  if (!open || !anchor || !container) return null;

  return createPortal(
    <>
      {sheet ? (
        <div
          aria-hidden="true"
          className="ui-popup-sheet-backdrop"
          data-glass-skip=""
          data-select-sheet-backdrop=""
          onClick={sheet.onDismiss}
        />
      ) : null}
      <div
        data-glass-skip=""
        {...props}
        className={cn("ui-select-content", sheet && "ui-select-sheet", className)}
        ref={ref}
        style={position}
      >
        <GlassPane />
        {sheet ? (
          <div aria-hidden="true" className="ui-popup-sheet-header">
            <span className="ui-popup-sheet-title">{sheet.title}</span>
          </div>
        ) : null}
        <div className="ui-popup-list">{children}</div>
      </div>
    </>,
    container,
  );
}
