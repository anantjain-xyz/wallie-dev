"use client";

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import {
  applySidebarWidth,
  useSidebarWidth,
  writeSidebarWidth,
} from "@/components/app-shell/sidebar-width-preference";
import {
  clampSidebarWidth,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from "@/components/app-shell/sidebar-width";

const KEYBOARD_STEP = 16;
const KEYBOARD_LARGE_STEP = 64;
/** Set on `<html>` during a drag so the cursor holds and the page's text is not selected. */
const RESIZING_ATTRIBUTE = "data-sidebar-resizing";

type Drag = {
  frame: number | null;
  pointerId: number;
  startWidth: number;
  startX: number;
  width: number;
};

/**
 * The rail's right edge: drag it, or focus it and use the arrow keys, to set
 * the sidebar's width. Double-click restores the default.
 */
export function SidebarResizeHandle() {
  const width = useSidebarWidth();
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(
    () => () => {
      // Unmounting mid-drag must not leave the page unselectable.
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
      drag.current = null;
      document.documentElement.removeAttribute(RESIZING_ATTRIBUTE);
    },
    [],
  );

  function finish(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    document.documentElement.removeAttribute(RESIZING_ATTRIBUTE);
    setDragging(false);
    writeSidebarWidth(current.width);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    const rail = event.currentTarget.parentElement;
    if (!rail) return;
    event.preventDefault();
    const startWidth = clampSidebarWidth(rail.getBoundingClientRect().width);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      frame: null,
      pointerId: event.pointerId,
      startWidth,
      startX: event.clientX,
      width: startWidth,
    };
    document.documentElement.setAttribute(RESIZING_ATTRIBUTE, "");
    setDragging(true);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.width = clampSidebarWidth(current.startWidth + event.clientX - current.startX);
    current.frame ??= requestAnimationFrame(() => {
      current.frame = null;
      applySidebarWidth(current.width);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP;
    let next: number;
    if (event.key === "ArrowLeft") next = width - step;
    else if (event.key === "ArrowRight") next = width + step;
    else if (event.key === "Home") next = SIDEBAR_WIDTH_MIN;
    else if (event.key === "End") next = SIDEBAR_WIDTH_MAX;
    else return;
    event.preventDefault();
    writeSidebarWidth(next);
  }

  return (
    <div
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemax={SIDEBAR_WIDTH_MAX}
      aria-valuemin={SIDEBAR_WIDTH_MIN}
      aria-valuenow={width}
      className="ui-sidebar-resize-handle"
      data-dragging={dragging ? "" : undefined}
      data-sidebar-resize-handle=""
      onDoubleClick={() => writeSidebarWidth(null)}
      onKeyDown={onKeyDown}
      onLostPointerCapture={finish}
      onPointerCancel={finish}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      role="separator"
      tabIndex={0}
    />
  );
}
