"use client";

import { useEffect, useRef } from "react";

function targetOf(hash: string) {
  if (hash.length < 2) return null;
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return null;
  }
}

/**
 * Opens the enclosing collapsed section when a link points inside it: on
 * arrival with a hash, on a hash change, and on a same-page link click (Next
 * links move to a hash without a hashchange event). Renders nothing visible.
 */
export function DisclosureHashReveal() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const details = ref.current?.closest("details");
    if (!details) return;
    const reveal = (hash: string) => {
      const target = targetOf(hash);
      if (!target || !details.contains(target)) return null;
      details.open = true;
      return target;
    };
    // The section may stream in after the browser tried to scroll to it.
    const revealAndScroll = () => reveal(window.location.hash)?.scrollIntoView();
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const { location } = window;
      if (
        anchor.origin !== location.origin ||
        anchor.pathname !== location.pathname ||
        anchor.search !== location.search
      )
        return;
      // Capture phase: opens before the router scrolls to the target.
      reveal(anchor.hash);
    };
    revealAndScroll();
    window.addEventListener("hashchange", revealAndScroll);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", revealAndScroll);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
  return <span hidden ref={ref} />;
}
