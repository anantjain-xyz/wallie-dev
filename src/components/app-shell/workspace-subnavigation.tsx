"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import type {
  NavigationGroup,
  NavigationLink,
} from "@/components/app-shell/grouped-workspace-navigation";
import { cn } from "@/lib/utils";

function revealFactoryTab(row: HTMLElement, tab: Element) {
  const { left, right } = row.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < left + 4) row.scrollLeft += bounds.left - (left + 4);
  else if (bounds.right > right - 4) row.scrollLeft += bounds.right - (right - 4);
}

export function FactorySubNavigation({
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
      if (row.scrollWidth > row.clientWidth) revealFactoryTab(row, current);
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
      data-factory-subnav=""
    >
      <nav
        aria-label={`${label} views`}
        className="flex items-center gap-1 overflow-x-auto overscroll-x-contain scroll-px-2 px-3 py-1.5 [&::-webkit-scrollbar]:h-1 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border-strong md:flex-col md:items-stretch md:gap-6 md:overflow-visible md:p-3"
        onFocus={({ currentTarget, target }) => {
          if (
            target.matches(":focus-visible") &&
            currentTarget.scrollWidth > currentTarget.clientWidth
          ) {
            revealFactoryTab(currentTarget, target);
          }
        }}
        ref={rowRef}
      >
        {groups.map((group, groupIndex) => (
          <div
            className="flex shrink-0 items-center gap-1 md:flex-col md:items-stretch md:gap-0.5"
            key={group.id}
            role={group.label ? "group" : undefined}
            aria-labelledby={group.label ? `factory-nav-group-${group.id}` : undefined}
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
                id={`factory-nav-group-${group.id}`}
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

export function WorkspaceGroupTabs({
  label,
  sections,
  singleRow,
  tabs,
}: {
  label: string;
  sections: readonly NavigationLink[];
  singleRow?: boolean;
  tabs: readonly NavigationLink[];
}) {
  const rowRef = useRef<HTMLElement>(null);
  const activeLabel = singleRow ? tabs.find(({ active }) => active)?.label : undefined;

  useEffect(() => {
    const row = rowRef.current;
    const current = row?.querySelector('[aria-current="page"]');
    if (!row || !current) return;
    revealFactoryTab(row, current);
    const resize = new ResizeObserver(() => revealFactoryTab(row, current));
    resize.observe(row);
    return () => resize.disconnect();
  }, [activeLabel, tabs.length]);

  if (tabs.length === 0) return null;
  const links = (entries: readonly NavigationLink[], secondary = false) =>
    entries.map(({ active, href, label, opensInNewTab }) => (
      <Link
        aria-current={active ? "page" : undefined}
        aria-label={opensInNewTab ? `${label} (opens in a new tab)` : undefined}
        className={cn(
          secondary
            ? "ui-workspace-subnav-link inline-flex min-h-11 items-center rounded-[6px] px-1 text-[13px] text-muted hover:text-foreground sm:min-h-8"
            : "ui-workspace-tab",
          singleRow ? "shrink-0 whitespace-nowrap" : "text-wrap",
          opensInNewTab && "gap-1",
        )}
        href={href}
        key={label}
        prefetch={false}
        rel={opensInNewTab ? "noopener noreferrer" : undefined}
        target={opensInNewTab ? "_blank" : undefined}
      >
        {label}
        {opensInNewTab ? <span aria-hidden="true">↗</span> : null}
      </Link>
    ));

  return (
    <div className="border-b border-border">
      <div className="mx-auto max-w-[1080px] px-4 sm:px-8">
        <nav
          aria-label={`${label} views`}
          className={cn(
            "flex gap-x-3",
            singleRow
              ? "overflow-x-auto overscroll-x-contain scroll-px-1 px-1 [&::-webkit-scrollbar]:h-1 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border-strong"
              : "flex-wrap",
          )}
          onFocus={
            singleRow
              ? ({ currentTarget, target }) => {
                  if (target.matches(":focus-visible")) revealFactoryTab(currentTarget, target);
                }
              : undefined
          }
          ref={singleRow ? rowRef : undefined}
        >
          {links(tabs)}
        </nav>
        {sections.length ? (
          <nav
            aria-label={`${label} sections`}
            className="flex flex-wrap gap-x-3 border-t border-border"
          >
            {links(sections, true)}
          </nav>
        ) : null}
      </div>
    </div>
  );
}
