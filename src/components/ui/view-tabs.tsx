import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

type ViewTabProps = Omit<ComponentProps<typeof Link>, "aria-current" | "children" | "className"> & {
  children: ReactNode;
  /** Shown after the label in muted tabular figures. */
  count?: number;
  current: boolean;
};

/**
 * One link in a row of page views, such as the Inbox "All / Reviews /
 * Clarifications" tabs. The link stays a 44px touch target on phones while
 * the inner pill draws the 32px selected state (`ui-view-tab-pill`); from
 * `sm` up the pill is the square-cornered desktop tab. Wrap the row in a
 * labelled `<nav>`. See docs/design/accessibility-primitives.md.
 */
export function ViewTab({ children, count, current, ...link }: ViewTabProps) {
  return (
    <Link {...link} aria-current={current ? "page" : undefined} className="ui-view-tab">
      <span className="ui-view-tab-pill">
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
