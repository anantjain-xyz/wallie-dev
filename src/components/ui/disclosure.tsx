"use client";

import { useState, type ComponentPropsWithRef, type ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";

export type DisclosureProps = Omit<ComponentPropsWithRef<"details">, "children" | "open"> & {
  /** The always-visible label. Keep it short: it is the summary's accessible name. */
  summary: ReactNode;
  /** Optional trailing text in the summary row, such as a count or current value. */
  meta?: ReactNode;
  /**
   * Opens the disclosure on mount, and again whenever it turns true (an error
   * or a stale result that needs attention). It never closes it: once rendered,
   * the person owns the open state.
   */
  defaultOpen?: boolean;
  summaryClassName?: string;
  bodyClassName?: string;
  children: ReactNode;
};

/**
 * A native `<details>`/`<summary>` with the browser's marker replaced by a
 * chevron that points right when closed and down when open (see
 * `.ui-disclosure` in globals.css). The native element keeps keyboard, find-in-
 * page and assistive-technology behaviour; `onToggle` and `ref` pass straight
 * through to it.
 */
export function Disclosure({
  bodyClassName,
  children,
  className,
  defaultOpen = false,
  meta,
  onToggle,
  summary,
  summaryClassName,
  ...props
}: DisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [requestedOpen, setRequestedOpen] = useState(defaultOpen);
  // Adjust state while rendering (not in an effect) when the request changes.
  if (requestedOpen !== defaultOpen) {
    setRequestedOpen(defaultOpen);
    if (defaultOpen) setOpen(true);
  }
  const hasMeta = meta !== null && meta !== undefined && meta !== false;

  return (
    <details
      className={cn("ui-disclosure", className)}
      {...props}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        onToggle?.(event);
      }}
      open={open}
    >
      <summary className={cn("ui-disclosure-summary", summaryClassName)}>
        <ChevronDownIcon className="ui-disclosure-icon" />
        <span className="ui-disclosure-label">{summary}</span>
        {hasMeta ? (
          <span className="ui-disclosure-meta">
            <span className="sr-only">, </span>
            {meta}
          </span>
        ) : null}
      </summary>
      <div className={cn("ui-disclosure-body", bodyClassName)}>{children}</div>
    </details>
  );
}
