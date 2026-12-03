"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import type {
  NavigationGroup,
  NavigationLink,
} from "@/components/app-shell/grouped-workspace-navigation";
import { PAGE_WIDTH_WITH_NAV } from "@/components/ui/page-sections";
import { cn } from "@/lib/utils";

function revealCurrentLink(row: HTMLElement, tab: Element) {
  const { left, right } = row.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < left + 4) row.scrollLeft += bounds.left - (left + 4);
  else if (bounds.right > right - 4) row.scrollLeft += bounds.right - (right - 4);
}

/**
 * The second-level sidebar for a destination with many grouped views (Factory):
 * a sticky column beside the page from md up, a scrolling row above it below.
 */
export function WorkspaceSubNavigation({
  groups,
  label,
}: {
  groups: readonly NavigationGroup[];
  label: string;
}) {
  const rowRef = useRef<HTMLElement>(null);
  const activeLabel = groups.flatMap((group) => group.items).find(({ active }) => active)?.label;

  useEffect(() => {
    const row = rowRef.current;
    const current = row?.querySelector('[aria-current="page"]');
    if (!row || !current) return;
    const revealIfHorizontal = () => {
      if (row.scrollWidth > row.clientWidth) revealCurrentLink(row, current);
    };
    revealIfHorizontal();
    const resize = new ResizeObserver(revealIfHorizontal);
    resize.observe(row);
    return () => resize.disconnect();
  }, [activeLabel, groups.length]);

  if (groups.length === 0) return null;

  return (
    <div
      className="min-w-0 border-b border-border bg-sheet md:sticky md:top-[var(--shell-scroll-padding)] md:h-[calc(100svh-var(--shell-scroll-padding))] md:w-46 md:shrink-0 md:self-start md:overflow-y-auto md:overscroll-contain md:border-r md:border-b-0 md:dark:bg-canvas"
      data-workspace-subnav=""
    >
      <nav
        aria-label={`${label} views`}
        className="flex items-center gap-1 overflow-x-auto overscroll-x-contain scroll-px-2 px-3 py-1.5 [&::-webkit-scrollbar]:h-1 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border-strong md:flex-col md:items-stretch md:gap-6 md:overflow-visible md:p-3"
        onFocus={({ currentTarget, target }) => {
          if (
            target.matches(":focus-visible") &&
            currentTarget.scrollWidth > currentTarget.clientWidth
          ) {
            revealCurrentLink(currentTarget, target);
          }
        }}
        ref={rowRef}
      >
        {groups.map((group, groupIndex) => (
          <div
            className="flex shrink-0 items-center gap-1 md:flex-col md:items-stretch md:gap-0.5"
            key={group.id}
            role={group.label ? "group" : undefined}
            aria-labelledby={group.label ? `workspace-nav-group-${group.id}` : undefined}
          >
            {groupIndex > 0 ? (
              <span
                aria-hidden="true"
                className="mx-1 h-4 w-px shrink-0 bg-border-strong md:hidden"
              />
            ) : null}
            {group.label ? (
              <span
                className="type-annotation hidden px-3 pb-1 font-semibold tracking-wide text-muted uppercase md:block"
                id={`workspace-nav-group-${group.id}`}
              >
                {group.label}
              </span>
            ) : null}
            {group.items.map(({ active, href, label: itemLabel }) => (
              <Link
                aria-current={active ? "page" : undefined}
                className={cn("ui-factory-nav-link", group.label && "md:ms-2")}
                href={href}
                key={itemLabel}
                prefetch={false}
              >
                {itemLabel}
              </Link>
            ))}
          </div>
        ))}
      </nav>
    </div>
  );
}

/**
 * The view row for a destination with a handful of flat views (Insights):
 * underlined tabs above the page, in the page's own frame (1080px, or the wider
 * one a page with an "On this page" column uses) so they line up with its title. Each tab is a route, so the current one is
 * `aria-current="page"` and stays current on that view's detail pages. Below
 * the width that fits them all, the row scrolls and keeps the current tab in view.
 */
export function WorkspaceViewTabs({
  label,
  tabs,
  wide = false,
}: {
  label: string;
  tabs: readonly NavigationLink[];
  /** The page under the row uses the wider "On this page" frame (a run page). */
  wide?: boolean;
}) {
  const rowRef = useRef<HTMLElement>(null);
  const activeLabel = tabs.find(({ active }) => active)?.label;

  useEffect(() => {
    const row = rowRef.current;
    const current = row?.querySelector('[aria-current="page"]');
    if (!row || !current) return;
    const reveal = () => revealCurrentLink(row, current);
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(row);
    return () => resize.disconnect();
  }, [activeLabel, tabs.length]);

  if (tabs.length === 0) return null;

  return (
    <div className="border-b border-border" data-workspace-view-tabs="">
      <div className={cn("mx-auto px-4 sm:px-8", wide ? PAGE_WIDTH_WITH_NAV : "max-w-[1080px]")}>
        <nav
          aria-label={`${label} views`}
          className="-mx-1 -mb-px flex gap-x-4 overflow-x-auto overscroll-x-contain scroll-px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onFocus={({ currentTarget, target }) => {
            if (target.matches(":focus-visible")) revealCurrentLink(currentTarget, target);
          }}
          ref={rowRef}
        >
          {tabs.map(({ active, href, label: itemLabel }) => (
            <Link
              aria-current={active ? "page" : undefined}
              className="ui-workspace-tab"
              href={href}
              key={itemLabel}
              prefetch={false}
            >
              {itemLabel}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
