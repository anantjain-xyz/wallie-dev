import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { LinkHighlight, LinkLens } from "@/components/ui/glass-lens";
import { cn } from "@/lib/utils";

/**
 * The labelled `<nav>` around a row of `ViewTab`s. The selected view's glass pill slides between
 * them, and the row scrolls sideways where it does not fit. `value` names the current view. The
 * lens repaints the labels it passes, `sr-only` text included: give such text `text-[0px]` too.
 */
export function ViewTabs({
  children,
  className,
  value,
  ...props
}: ComponentProps<"nav"> & { value: string }) {
  return (
    <nav {...props} className={cn("ui-lens-scroller", className)}>
      <div className="ui-segmented ui-view-tabs">
        <LinkLens value={value}>{children}</LinkLens>
      </div>
    </nav>
  );
}

type ViewTabProps = Omit<ComponentProps<typeof Link>, "aria-current" | "children" | "className"> & {
  children: ReactNode;
  /** Shown after the label in muted tabular figures. */
  count?: number;
  current: boolean;
};

/**
 * One link in a `ViewTabs` row of page views, such as the Inbox "All / Reviews /
 * Clarifications" tabs. The link stays a 44px touch target on phones while
 * the inner pill (`ui-view-tab-pill`) draws the 32px selected state; from
 * `sm` up the row is a segmented track. See docs/design/accessibility-primitives.md.
 */
export function ViewTab({ children, count, current, ...link }: ViewTabProps) {
  return (
    <Link {...link} aria-current={current ? "page" : undefined} className="ui-view-tab">
      <span className="ui-view-tab-pill">
        <LinkHighlight current={current} />
        <span className="ui-view-tab-label">
          {children}
          {count === undefined ? null : (
            <>
              {" "}
              <span className="ui-view-tab-count">{count.toLocaleString("en-US")}</span>
            </>
          )}
        </span>
      </span>
    </Link>
  );
}
