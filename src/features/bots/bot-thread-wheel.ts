"use client";

import { useEffect, type RefObject } from "react";

/** A wheel "line" in pixels, for browsers that report lines instead of pixels. */
const LINE_PX = 20;

/** Whether something between `target` and `root` scrolls vertically by itself. */
function scrollsItself(target: Element, root: Element) {
  for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight) continue;
    if (/^(auto|scroll)$/u.test(getComputedStyle(node).overflowY)) return true;
  }
  return false;
}

/**
 * The thread is the only thing on the page that scrolls, so the wheel scrolls
 * it from anywhere in the app shell: the chat header, the composer, the top
 * bar. Whatever scrolls by itself (the thread, a long draft, a tall sidebar)
 * keeps its own wheel, and dialogs are outside the shell.
 */
export function useBotThreadWheel(scrollerRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const scroller = scrollerRef.current;
    const root = scroller?.closest("[data-app-shell]");
    if (!scroller || !root) return;
    const onWheel = (event: Event) => {
      const { ctrlKey, deltaMode, deltaY, target } = event as WheelEvent;
      // Ctrl and the wheel (or a trackpad pinch) zooms.
      if (ctrlKey || !deltaY || !(target instanceof Element)) return;
      if (scroller.contains(target) || scrollsItself(target, root)) return;
      const unit = deltaMode === 1 ? LINE_PX : deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollTop += deltaY * unit;
    };
    root.addEventListener("wheel", onWheel, { passive: true });
    return () => root.removeEventListener("wheel", onWheel);
  }, [scrollerRef]);
}
