"use client";

import { useEffect, type RefObject } from "react";

/** How close to the end the thread counts as read to the bottom (the chat view's own threshold). */
const PINNED_PX = 48;

/**
 * Keeps the thread at its newest message when the conversation column changes width, as it
 * does when the docked Details panel opens or closes beside it. The chat view follows new
 * messages itself; a width change reflows the thread without one, so it is followed here.
 */
export function useBotThreadPinnedOnResize(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const scroller = rootRef.current?.querySelector<HTMLElement>("[data-bot-thread-scroller]");
    if (!scroller || typeof ResizeObserver === "undefined") return;
    const atEnd = () =>
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < PINNED_PX;
    let pinned = atEnd();
    let width = scroller.clientWidth;
    const onScroll = () => {
      pinned = atEnd();
    };
    const observer = new ResizeObserver(() => {
      if (scroller.clientWidth === width) return;
      width = scroller.clientWidth;
      if (pinned) scroller.scrollTop = scroller.scrollHeight;
    });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [rootRef]);
}
