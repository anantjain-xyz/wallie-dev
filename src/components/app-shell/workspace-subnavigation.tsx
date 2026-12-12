"use client";

import type { NavigationGroup } from "@/components/app-shell/grouped-workspace-navigation";
import { SectionPicker } from "@/components/ui/section-picker";
import { cn } from "@/lib/utils";

/**
 * The page picker for a destination with views (Analytics, Factory, Workspace),
 * shown where the rail is hidden (below lg, or xl for wide content). On desktop
 * the rail lists the same pages under the destination. The picker names the
 * current view and opens every view, grouped, in a bottom sheet.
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
