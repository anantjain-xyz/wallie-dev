"use client";

import Link from "next/link";
import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import { useEffect, useRef } from "react";

import type {
  NavigationGroup,
  NavigationLink,
} from "@/components/app-shell/grouped-workspace-navigation";
import { PAGE_WIDTH_WITH_NAV } from "@/components/ui/page-sections";
import { SectionPicker } from "@/components/ui/section-picker";
import { cn } from "@/lib/utils";

function revealCurrentLink(row: HTMLElement, tab: Element) {
  const { left, right } = row.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < left + 4) row.scrollLeft += bounds.left - (left + 4);
  else if (bounds.right > right - 4) row.scrollLeft += bounds.right - (right - 4);
}

/**
 * The page picker for a destination with many grouped views (Factory), shown
 * where the rail is hidden (below lg, or xl for wide content). On desktop the
 * rail lists the same pages in the destination's collapsible group. The picker
 * names the current view and opens every view, grouped, in a bottom sheet.
 */
export function WorkspaceSubNavigation({
  groups,
  label,
  wideContent = false,
}: {
  groups: readonly NavigationGroup[];
  label: string;
  /** The rail appears from xl, not lg, on this page. */
  wideContent?: boolean;
}) {
  const items = groups.flatMap((group) => group.items);
  const activeIndex = items.findIndex(({ active }) => active);
  const activeLabel = items[activeIndex]?.label;

  if (groups.length === 0) return null;

  return (
    <div
      className={cn(
        "min-w-0 border-b border-border bg-sheet px-3 py-1.5",
        wideContent ? "xl:hidden" : "lg:hidden",
      )}
      data-workspace-subnav=""
    >
      <SectionPicker
        groups={groups.map((group) => ({
          id: group.id,
          label: group.label,
          items: group.items.map(({ active, href, label: itemLabel }) => ({
            current: active,
            href,
            id: itemLabel,
            label: itemLabel,
          })),
        }))}
        hiddenPrefix={`${label} view:`}
        meta={activeLabel ? `${activeIndex + 1} of ${items.length}` : `${items.length} pages`}
        title={`${label} views`}
        value={activeLabel ?? label}
      />
    </div>
  );
}

/**
 * The view row for a destination with a handful of flat views (Analytics):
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
            >
              {itemLabel}
              <LinkPendingHint />
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
