"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { enterContent } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

export function WorkspaceNavigation({
  children,
  className,
  pathname,
}: {
  children: ReactNode;
  className?: string;
  pathname: string;
}) {
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    let frame = 0;
    let placed = "";
    const measure = (resize = false) => {
      // The deepest visible current link: the open page under a destination, else the destination.
      // Bot and session rows mark themselves: those lists reorder live, which this does not
      // observe, and a session row keeps its own highlight under the Sessions destination.
      const active = Array.from(
        nav.querySelectorAll<HTMLElement>(
          '[aria-current="page"]:not([data-bot-row]):not([data-session-link])',
        ),
      ).findLast((link) => link.offsetWidth > 0);
      if (!active) {
        placed = "";
        delete nav.dataset.indicatorReady;
        return;
      }
      const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = active;
      const place = `${left} ${top} ${width} ${height}`;
      if (place === placed) return;
      placed = place;
      if (resize) delete nav.dataset.indicatorAnimated;
      nav.style.setProperty("--nav-x", `${left}px`);
      nav.style.setProperty("--nav-y", `${top}px`);
      nav.style.setProperty("--nav-width", `${width}px`);
      nav.style.setProperty("--nav-height", `${height}px`);
      nav.dataset.indicatorReady = "true";
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        nav.dataset.indicatorAnimated = "true";
      });
    };
    measureRef.current = () => measure();
    measure();
    const observer = new ResizeObserver(() => measure(true));
    observer.observe(nav);
    // Rows come and go above the current link (the bot list loads, a bot is
    // added) without resizing the navigation: the highlight follows its link.
    const rows = new MutationObserver(() => measure(true));
    rows.observe(nav, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      rows.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  useLayoutEffect(() => {
    measureRef.current?.();
  }, [pathname]);
  return (
    <nav aria-label="Workspace navigation" className={cn("ui-shell-nav", className)} ref={navRef}>
      <span aria-hidden="true" className="ui-shell-nav-indicator" />
      {children}
    </nav>
  );
}

/** Animate the committed page once its streamed content is usable, preserving its mounted state. */
export function RouteEntrance({ pathname }: { pathname: string }) {
  const previousPath = useRef(pathname);
  useLayoutEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    const main = document.getElementById("main-content");
    if (!main) return;
    let animation: Animation | null = null;
    const observer = new MutationObserver(reveal);
    function reveal() {
      if (!main || main.querySelector("[data-route-loading]") || !main.querySelector("h1")) return;
      observer.disconnect();
      animation = enterContent(main);
    }
    observer.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-route-loading"],
    });
    reveal();
    return () => {
      observer.disconnect();
      animation?.cancel();
    };
  }, [pathname]);
  return null;
}
