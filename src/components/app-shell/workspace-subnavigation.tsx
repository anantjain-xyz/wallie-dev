"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import type { NavigationGroup } from "@/components/app-shell/grouped-workspace-navigation";
import { cn } from "@/lib/utils";

function revealCurrentLink(row: HTMLElement, tab: Element) {
  const { left, right } = row.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < left + 4) row.scrollLeft += bounds.left - (left + 4);
  else if (bounds.right > right - 4) row.scrollLeft += bounds.right - (right - 4);
}

/**
 * The second-level sidebar for a destination with views (Factory, Insights):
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
 * The third-level column for a view with sections (Insights Failures): the
 * Factory "On this page" look, but each item is a route, so the current one
 * is `aria-current="page"` and it stays current on that section's detail pages.
 */
export function WorkspaceSectionNavigation({
  group,
  label,
}: {
  group: NavigationGroup;
  label: string;
}) {
  return (
    <nav
      aria-label={`${label} sections`}
      className="min-w-0 lg:sticky lg:top-[calc(var(--shell-scroll-padding)+16px)] lg:max-h-[calc(100dvh-var(--shell-scroll-padding)-24px)] lg:self-start lg:overflow-y-auto"
    >
      {group.label ? (
        <p className="type-label hidden px-3 pb-1 text-muted lg:block">{group.label}</p>
      ) : null}
      <ul
        aria-label={group.label}
        className="flex gap-1 overflow-x-auto pb-2 lg:block lg:space-y-0.5 lg:overflow-visible lg:pb-0"
      >
        {group.items.map(({ active, href, label: itemLabel }) => (
          <li className="shrink-0" key={itemLabel}>
            <Link
              aria-current={active ? "page" : undefined}
              className={cn(
                "settings-anchor whitespace-nowrap",
                active && "settings-anchor-active",
              )}
              href={href}
              prefetch={false}
            >
              {itemLabel}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
