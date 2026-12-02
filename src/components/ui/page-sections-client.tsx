"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Client halves of the shared page sections (see `page-sections.tsx`). Import
 * these only on pages that need them; the page itself stays a server component.
 */

export type OnThisPageItem = {
  id: string;
  label: string;
  /** Only when the sections are numbered steps. */
  number?: number;
  /** `edited` for unsaved changes, `issue` for errors, `warning` for "1 expiring". */
  badge?: { tone: "edited" | "issue" | "neutral" | "warning"; text: string };
};
export type OnThisPageGroup = { label: string; items: OnThisPageItem[] };

const badgeTones = {
  edited: "bg-accent-soft text-accent",
  issue: "bg-danger-soft text-danger",
  neutral: "bg-control-muted text-muted",
  warning: "bg-warning-soft text-warning",
} as const;

/**
 * The "On this page" list, for pages with four or more sections. Item ids are
 * the sections' ids; the section in view is marked `aria-current="location"`.
 * Pass it as `nav` to `SectionNavLayout`.
 */
export function OnThisPage({ groups }: { groups: readonly OnThisPageGroup[] }) {
  const [active, setActive] = useState<string | null>(null);
  const ids = groups.flatMap(({ items }) => items.map(({ id }) => id)).join(" ");

  useEffect(() => {
    if (!("IntersectionObserver" in window)) return;
    // An observer reports only the sections that crossed a threshold, so keep the full set
    // of those in view and mark the first of them in page order.
    const order = ids.split(" ");
    const inView = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting) inView.add(target.id);
          else inView.delete(target.id);
        }
        setActive(order.find((id) => inView.has(id)) ?? null);
      },
      { rootMargin: "-140px 0px -60% 0px", threshold: [0, 1] },
    );
    for (const id of order) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    return () => observer.disconnect();
  }, [ids]);

  return (
    <nav
      aria-label="On this page"
      className="min-w-0 lg:sticky lg:top-[calc(var(--shell-scroll-padding)+16px)] lg:max-h-[calc(100dvh-var(--shell-scroll-padding)-24px)] lg:self-start lg:overflow-y-auto"
    >
      <div className="flex gap-3 overflow-x-auto pb-2 lg:block lg:space-y-4 lg:overflow-visible lg:pb-0">
        {groups.map((group) => (
          <div className="shrink-0" key={group.label}>
            <p className="type-label hidden px-3 pb-1 text-muted lg:block">{group.label}</p>
            <ul aria-label={group.label} className="flex gap-1 lg:block lg:space-y-0.5">
              {group.items.map((item) => (
                <li key={item.id}>
                  <a
                    aria-current={active === item.id ? "location" : undefined}
                    className={cn(
                      "settings-anchor whitespace-nowrap",
                      active === item.id && "settings-anchor-active",
                    )}
                    href={`#${item.id}`}
                  >
                    <span className="flex min-w-0 items-baseline gap-2">
                      {item.number ? (
                        <span
                          aria-hidden="true"
                          className="type-annotation w-4 shrink-0 text-end font-mono"
                        >
                          {item.number}
                        </span>
                      ) : null}
                      <span>{item.label}</span>
                    </span>
                    {item.badge ? (
                      <>
                        {/* Keeps the label and badge as separate words in the link's name. */}{" "}
                        <span
                          className={cn(
                            "type-annotation shrink-0 rounded-full px-1.5 py-px font-medium",
                            badgeTones[item.badge.tone],
                          )}
                        >
                          {item.badge.text}
                        </span>
                      </>
                    ) : null}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

/**
 * Keeps the status and draft actions in reach on a long page with a draft
 * lifecycle; put a `PinnedStatus` inside. While it is pinned, in-page jumps
 * land below it instead of underneath it.
 *
 * The shell paints these routes on the sheet surface, so the pinned bar masks
 * with that colour: a small gap above it, a slight overhang that hides the
 * side rules of the sections scrolling beneath, and a fade below.
 */
export function PinnedBar({ children }: { children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const measure = () => {
      root.style.scrollPaddingBlockStart =
        getComputedStyle(element).position === "sticky"
          ? `calc(var(--shell-scroll-padding) + ${Math.ceil(element.getBoundingClientRect().height) + 24}px)`
          : "";
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingBlockStart = "";
    };
  }, []);

  return (
    <div
      className="min-w-0 md:sticky md:top-[var(--shell-scroll-padding)] md:z-10 md:-mx-1 md:bg-sheet md:px-1 md:pt-2 md:after:pointer-events-none md:after:absolute md:after:inset-x-0 md:after:top-full md:after:h-6 md:after:bg-[linear-gradient(to_bottom,var(--surface-sheet),transparent)]"
      ref={bar}
    >
      {children}
    </div>
  );
}
