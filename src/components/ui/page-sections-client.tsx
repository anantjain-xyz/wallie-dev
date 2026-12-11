"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { SectionPicker } from "@/components/ui/section-picker";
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
  /** `edited` for unsaved changes, `issue` for errors, `warning` for "1 expiring", `success` for a passed step. */
  badge?: { tone: "edited" | "issue" | "neutral" | "success" | "warning"; text: string };
};
export type OnThisPageGroup = { label: string; items: OnThisPageItem[] };

const badgeTones = {
  edited: "bg-accent-soft text-accent",
  issue: "bg-danger-soft text-danger",
  neutral: "bg-control-muted text-muted",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
} as const;

/**
 * The "On this page" list, for pages with four or more sections. Item ids are
 * the sections' ids; the section in view is marked `aria-current="location"`.
 * Pass it as `nav` to `SectionNavLayout`. Below lg, where the list would be a
 * long sideways row, a single "On this page" button opens it as a bottom sheet;
 * picking a section opens any closed disclosure around it, jumps there, and
 * moves focus to its heading.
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

  const current = groups.flatMap(({ items }) => items).find(({ id }) => id === active);
  const count = ids ? ids.split(" ").length : 0;

  return (
    <div className="min-w-0 lg:contents">
      <SectionPicker
        className="lg:hidden"
        groups={groups.map((group) => ({
          id: group.label,
          label: group.label === "On this page" ? undefined : group.label,
          items: group.items.map((item) => ({
            current: active === item.id,
            href: `#${item.id}`,
            id: item.id,
            label: item.label,
            leading: item.number ? (
              <span aria-hidden="true" className="type-annotation w-4 shrink-0 text-end font-mono">
                {item.number}
              </span>
            ) : undefined,
            trailing: item.badge ? (
              <>
                {" "}
                <span
                  className={cn(
                    "type-annotation shrink-0 rounded-full px-1.5 py-px font-medium",
                    badgeTones[item.badge.tone],
                  )}
                >
                  {item.badge.text}
                </span>
              </>
            ) : undefined,
          })),
        }))}
        meta={current ? current.label : `${count} sections`}
        title="On this page"
        value="On this page"
      />
      <nav
        aria-label="On this page"
        className="min-w-0 max-lg:hidden lg:sticky lg:top-[calc(var(--shell-scroll-padding)+16px)] lg:max-h-[calc(100dvh-var(--shell-scroll-padding)-24px)] lg:self-start lg:overflow-y-auto"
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
    </div>
  );
}

/**
 * Keeps the status and draft actions in reach on a long page with a draft
 * lifecycle; put a `PinnedStatus` inside. From `md` up it sticks under the
 * shell header, and while it is pinned, in-page jumps land below it instead of
 * underneath it. Below `md` it is fixed to the bottom of the viewport, in thumb
 * reach and clear of the home indicator; the page gets matching bottom padding
 * (`--wallie-pinned-bar-height`) so nothing is hidden behind it.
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
      const position = getComputedStyle(element).position;
      const height = Math.ceil(element.getBoundingClientRect().height);
      root.style.scrollPaddingBlockStart =
        position === "sticky" ? `calc(var(--shell-scroll-padding) + ${height + 24}px)` : "";
      if (position === "fixed") {
        root.style.setProperty("--wallie-pinned-bar-height", `${height}px`);
        root.style.scrollPaddingBlockEnd = `${height + 16}px`;
      } else {
        root.style.removeProperty("--wallie-pinned-bar-height");
        root.style.scrollPaddingBlockEnd = "";
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingBlockStart = "";
      root.style.scrollPaddingBlockEnd = "";
      root.style.removeProperty("--wallie-pinned-bar-height");
    };
  }, []);

  return (
    <div
      className="min-w-0 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-10 max-md:max-h-[50svh] max-md:overflow-y-auto max-md:overscroll-contain max-md:border-t max-md:border-border max-md:bg-sheet max-md:ps-[max(0.5rem,env(safe-area-inset-left))] max-md:pe-[max(0.5rem,env(safe-area-inset-right))] max-md:pt-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))] max-md:shadow-[0_-4px_12px_rgb(0_0_0/0.06)] max-md:[&>.ui-sheet]:border-0 max-md:[&>.ui-sheet]:px-2 max-md:[&>.ui-sheet]:py-1 max-md:[&>.ui-sheet]:shadow-none md:sticky md:top-[var(--shell-scroll-padding)] md:z-10 md:-mx-1 md:bg-sheet md:px-1 md:pt-2 md:after:pointer-events-none md:after:absolute md:after:inset-x-0 md:after:top-full md:after:h-6 md:after:bg-[linear-gradient(to_bottom,var(--surface-sheet),transparent)]"
      ref={bar}
    >
      {children}
    </div>
  );
}
