import type { ComponentPropsWithRef, ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";

export type DisclosureProps = Omit<ComponentPropsWithRef<"details">, "children"> & {
  /** The always-visible label. Keep it short: it is the summary's accessible name. */
  summary: ReactNode;
  /** Optional trailing text in the summary row, such as a count or current value. */
  meta?: ReactNode;
  summaryClassName?: string;
  bodyClassName?: string;
  children: ReactNode;
};

/**
 * A native `<details>`/`<summary>` with the browser's marker replaced by a
 * chevron that points right when closed and down when open (see
 * `.ui-disclosure` in globals.css). The native element keeps keyboard, find-in-
 * page and assistive-technology behaviour; `open`, `onToggle` and `ref` pass
 * straight through to it.
 */
export function Disclosure({
  bodyClassName,
  children,
  className,
  meta,
  summary,
  summaryClassName,
  ...props
}: DisclosureProps) {
  return (
    <details className={cn("ui-disclosure", className)} {...props}>
      <summary className={cn("ui-disclosure-summary", summaryClassName)}>
        <ChevronDownIcon className="ui-disclosure-icon" />
        <span className="ui-disclosure-label">{summary}</span>
        {meta ? <span className="ui-disclosure-meta">{meta}</span> : null}
      </summary>
      <div className={cn("ui-disclosure-body", bodyClassName)}>{children}</div>
    </details>
  );
}
