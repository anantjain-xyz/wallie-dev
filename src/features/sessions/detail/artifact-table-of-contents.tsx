"use client";

import { type MouseEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { MarkdownHeading } from "@/components/shared/markdown-headings";
import { allowsMotion } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

import styles from "./session-review-layout.module.css";

const ACTIVATION_BREATHING_ROOM = 32;
const DEFAULT_SHELL_SCROLL_PADDING = 48;
const ACTIVE_LOCK_MS = 900;

function pixels(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * The viewport line a heading must reach to count as current. A jump rests a
 * heading below the shell's scroll padding by its own scroll margin, so the
 * line sits past both; otherwise the destination of a jump is never current.
 */
function activationOffset(heading: Element): number {
  const padding = pixels(
    getComputedStyle(document.documentElement).scrollPaddingBlockStart,
    DEFAULT_SHELL_SCROLL_PADDING,
  );
  const margin = pixels(getComputedStyle(heading).scrollMarginBlockStart, 0);
  return padding + margin + ACTIVATION_BREATHING_ROOM;
}

// Heading IDs are assigned in the browser, so the native fragment jump finds
// nothing while the page loads. Remember the fragment already honored on this
// page so a remounted outline does not pull the reader back to it; another
// session can share the same heading IDs and still gets its own jump.
let honoredFragment: string | null = null;

function scrollToFragment(headings: readonly MarkdownHeading[]) {
  const fragment = window.location.hash;
  const target = window.location.pathname + fragment;
  if (fragment.length < 2 || target === honoredFragment) return;
  let id: string;
  try {
    id = decodeURIComponent(fragment.slice(1));
  } catch {
    return;
  }
  if (!headings.some((heading) => heading.id === id)) return;
  honoredFragment = target;
  document.getElementById(id)?.scrollIntoView({ block: "start" });
}

const subscribeToNothing = () => () => undefined;

/**
 * Holds the rail open in server HTML so the artifact column does not reflow
 * when the outline arrives. Renders nothing once the page has hydrated.
 */
export function ArtifactTableOfContentsPlaceholder() {
  const hydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  if (hydrated) return null;
  return (
    <nav aria-busy="true" aria-label="Table of contents" className={styles.toc}>
      <p className="mb-1.5 text-sm font-semibold text-foreground">Table of contents</p>
    </nav>
  );
}

/**
 * Outline for the rendered artifact. Headings are read from the live DOM of
 * the canonical server-rendered HTML, so the active section is tracked without
 * parsing untrusted Markdown in the browser.
 */
export function ArtifactTableOfContents({
  headings,
  className,
}: {
  headings: readonly MarkdownHeading[];
  className?: string;
}) {
  const [activeId, setActiveId] = useState<string | null>(headings[0]?.id ?? null);
  const containerRef = useRef<HTMLElement | null>(null);
  const linkRefs = useRef(new Map<string, HTMLAnchorElement>());
  const lockRef = useRef<{ id: string; until: number } | null>(null);
  const frameRef = useRef<number | null>(null);

  const minLevel = useMemo(
    () => headings.reduce((min, heading) => Math.min(min, heading.level), 4),
    [headings],
  );

  useEffect(() => {
    if (headings.length === 0) return;
    // A new outline starts tracking from scratch.
    lockRef.current = null;

    const resolveActive = () => {
      const current = headings;
      if (current.length === 0) {
        setActiveId(null);
        return;
      }

      const lock = lockRef.current;
      if (lock && window.performance.now() < lock.until) {
        setActiveId(lock.id);
        return;
      }
      lockRef.current = null;

      let offset: number | null = null;
      const atPageBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      // Default to the first heading so reading above the first section still
      // highlights the opening section instead of dropping the highlight.
      let next = current[0]!.id;
      for (const heading of current) {
        const element = document.getElementById(heading.id);
        if (!element) continue;
        // Artifact headings share one scroll margin, so measure it once.
        offset ??= activationOffset(element);
        const top = element.getBoundingClientRect().top;
        if (top <= offset) next = heading.id;
        // Short trailing sections never cross the activation line; at the
        // document bottom the last heading within the viewport is active.
        if (atPageBottom && top <= window.innerHeight) next = heading.id;
      }
      setActiveId(next);
    };

    const schedule = () => {
      if (frameRef.current !== null) return;
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        resolveActive();
      });
    };

    const cancelLock = () => {
      lockRef.current = null;
    };

    scrollToFragment(headings);
    resolveActive();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    window.addEventListener("wheel", cancelLock, { passive: true });
    window.addEventListener("touchstart", cancelLock, { passive: true });

    const content = document.querySelector(".artifact-content");
    const observer =
      content && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (content) observer?.observe(content);

    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("wheel", cancelLock);
      window.removeEventListener("touchstart", cancelLock);
      observer?.disconnect();
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [headings]);

  // Keep the active link inside the rail's own scroll viewport without moving
  // the page (scrollIntoView would fight the reader's window scroll).
  useEffect(() => {
    const container = containerRef.current;
    const link = activeId ? linkRefs.current.get(activeId) : null;
    if (!container || !link) return;
    const containerRect = container.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    if (linkRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - linkRect.top + 8;
    } else if (linkRect.bottom > containerRect.bottom) {
      container.scrollTop += linkRect.bottom - containerRect.bottom + 8;
    }
  }, [activeId]);

  if (headings.length === 0) return null;

  function handleClick(event: MouseEvent<HTMLAnchorElement>, heading: MarkdownHeading) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // Keep browser-evidence hash routing intact; only move the viewport.
    event.preventDefault();
    // Hold the clicked heading through the smooth scroll instead of letting
    // intermediate headings steal the highlight.
    lockRef.current = { id: heading.id, until: event.timeStamp + ACTIVE_LOCK_MS };
    setActiveId(heading.id);
    const element = document.getElementById(heading.id);
    if (!element) return;
    element.scrollIntoView({
      block: "start",
      behavior: allowsMotion() ? "smooth" : "instant",
    });
    // Keyboard activation moves focus to the destination; mouse clicks leave
    // selection inside the artifact untouched.
    if (event.detail === 0) {
      element.tabIndex = -1;
      element.focus({ preventScroll: true });
    }
  }

  return (
    <nav
      aria-label="Table of contents"
      className={cn(styles.toc, className)}
      ref={(node) => {
        containerRef.current = node;
      }}
    >
      <p className="mb-1.5 text-sm font-semibold text-foreground">Table of contents</p>
      <ol className="border-l border-border text-xs leading-5">
        {headings.map((heading) => {
          const active = heading.id === activeId;
          const depth = Math.min(Math.max(heading.level - minLevel, 0), 3);
          return (
            <li key={heading.id}>
              <a
                aria-current={active ? "location" : undefined}
                className={cn(
                  "-ml-px block border-l-2 py-1 pe-1 text-muted transition-colors hover:text-foreground focus-visible:outline-accent motion-reduce:transition-none",
                  active ? "border-accent font-medium text-foreground" : "border-transparent",
                )}
                href={`#${heading.id}`}
                onClick={(event) => handleClick(event, heading)}
                ref={(node) => {
                  if (node) linkRefs.current.set(heading.id, node);
                  else linkRefs.current.delete(heading.id);
                }}
                style={{ paddingInlineStart: `${0.75 + depth * 0.75}rem` }}
              >
                <span className="line-clamp-2 [overflow-wrap:anywhere]">{heading.text}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
