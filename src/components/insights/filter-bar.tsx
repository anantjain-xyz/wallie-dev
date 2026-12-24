import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { Button, ButtonLink } from "@/components/ui/button";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { LinkHighlight, LinkLens } from "@/components/ui/glass-lens";
import { cn } from "@/lib/utils";

import { isAvailable, type Measure } from "./format";

/*
 * The one filter row at the top of an Insights page. Every control in it has
 * the app's filter-control height (FILTER_CONTROL_CLASS: 44px on touch, 36px
 * from md), including chips, which are 32px elsewhere in the app. These
 * components are server-safe: pass `href`s from a server page, or `onClick` /
 * `onValueChange` from a client component.
 */

/**
 * The filter row, on its own panel. `children` are controls only; the "data current as
 * of" line goes in `freshness`, as a caption under the controls. `plain` drops
 * the panel for a page whose row sits right under its header.
 */
export function FilterBar({
  children,
  className,
  freshness,
  label,
  variant = "bordered",
}: {
  children: ReactNode;
  className?: string;
  freshness?: ReactNode;
  /** Names the group of controls: "Failure group filters". */
  label: string;
  variant?: "bordered" | "plain";
}) {
  return (
    <div
      aria-label={label}
      className={cn(
        "mb-6 space-y-2",
        variant === "bordered" &&
          "rounded-panel border border-(--panel-edge) bg-panel p-3 shadow-(--shadow-panel)",
        className,
      )}
      role="group"
    >
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      {freshness}
    </div>
  );
}

const freshnessDots = {
  bad: "bg-viz-bad",
  good: "bg-viz-good",
  idle: "bg-viz-idle",
  warn: "bg-viz-warn",
} as const;

/**
 * The caption under the controls: "Data current as of 2 Dec, 14:05 UTC".
 * `tone` colours the dot (the text must still say the state); `action` is an
 * optional link such as "Refresh".
 */
export function Freshness({
  action,
  children,
  className,
  tone = "good",
}: {
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  tone?: keyof typeof freshnessDots;
}) {
  return (
    <p
      className={cn(
        "flex flex-wrap items-center gap-x-1.5 text-xs leading-4 text-muted",
        className,
      )}
    >
      {/* One item, so a long caption wraps beside the dot instead of dropping under it. */}
      <span className="flex min-w-0 items-start gap-1.5">
        <i
          aria-hidden="true"
          className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", freshnessDots[tone])}
        />
        <span className="min-w-0">{children}</span>
      </span>
      {action ? (
        <>
          <span aria-hidden="true">·</span>
          {action}
        </>
      ) : null}
    </p>
  );
}

export type SegmentedItem = {
  value: string;
  label: ReactNode;
  /** Render this option as a link (server pages). */
  href?: string;
  /**
   * For a button option that opens a panel instead of choosing a value
   * ("Custom" opening a date form): whether that panel is open now.
   */
  expanded?: boolean;
  /** The id of the panel `expanded` describes. */
  controls?: string;
};

/**
 * A segmented choice: date presets (7d / 30d / 90d / Custom), a sort order, a
 * breakdown attribute. Links when items have `href` (the current one gets
 * `aria-current`), otherwise toggle buttons with `aria-pressed`.
 */
export function SegmentedControl({
  className,
  disabled,
  items,
  label,
  onValueChange,
  value,
}: {
  className?: string;
  disabled?: boolean;
  items: readonly SegmentedItem[];
  /** Names the group: "Period". */
  label: string;
  onValueChange?: (value: string) => void;
  value: string;
}) {
  return (
    <div
      aria-label={label}
      className={cn("inline-flex max-w-full items-center", FILTER_CONTROL_CLASS, className)}
      role="group"
    >
      <div className="ui-lens-scroller">
        <div className="ui-segmented">
          <LinkLens value={value}>
            {items.map((option) => {
              const selected = option.value === value;
              // A disabled option must not navigate, so it falls back to a disabled button.
              return option.href && !disabled ? (
                <Link
                  aria-current={selected ? "true" : undefined}
                  className="ui-segment"
                  href={option.href}
                  key={option.value}
                  scroll={false}
                >
                  <LinkHighlight current={selected} />
                  {option.label}
                </Link>
              ) : (
                <button
                  aria-controls={option.expanded ? option.controls : undefined}
                  aria-expanded={option.expanded}
                  aria-pressed={selected}
                  className="ui-segment"
                  disabled={disabled}
                  key={option.value}
                  onClick={onValueChange ? () => onValueChange(option.value) : undefined}
                  type="button"
                >
                  <LinkHighlight current={selected} />
                  {option.label}
                </button>
              );
            })}
          </LinkLens>
        </div>
      </div>
    </div>
  );
}

export type FilterChipProps = {
  children: ReactNode;
  className?: string;
  /** How many rows the chip would show. Omitted when unavailable, never shown as 0 for unknown. */
  count?: Measure;
  disabled?: boolean;
  /** Render as a link (server pages). */
  href?: string;
  /** Toggle handler when rendered as a button (client filter components). */
  onClick?: () => void;
  pressed: boolean;
};

/**
 * A toggle filter with a count ("Open 8"). Same height as the selects beside
 * it. A link (`href`) marks the active chip with `aria-current`; a button uses
 * `aria-pressed`. Its fill is what says it is on, so it is not a glass button:
 * the glass would replace that fill.
 */
export function FilterChip({
  children,
  className,
  count,
  disabled,
  href,
  onClick,
  pressed,
}: FilterChipProps) {
  const classes = cn(
    "ui-filter-chip border-border-control px-2.5",
    FILTER_CONTROL_CLASS,
    pressed && "ui-filter-chip-active",
    className,
  );
  const content = (
    <>
      <span>{children}</span>{" "}
      {isAvailable(count) ? (
        <b className="type-annotation font-medium tabular-nums text-muted">{count}</b>
      ) : null}
    </>
  );
  if (href !== undefined && !disabled) {
    return (
      <Link
        aria-current={pressed ? "true" : undefined}
        className={classes}
        href={href}
        scroll={false}
      >
        {content}
      </Link>
    );
  }
  return (
    <button
      aria-pressed={pressed}
      className={classes}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {content}
    </button>
  );
}

const BUTTON_ONLY_PROPS = new Set([
  "disabled",
  "form",
  "formAction",
  "formEncType",
  "formMethod",
  "formNoValidate",
  "formTarget",
  "name",
  "popoverTarget",
  "popoverTargetAction",
  "value",
]);

/** A plain button or link in the filter row ("Clear", "Export"), at control height. */
export function FilterButton({
  children,
  className,
  href,
  ...props
}: Omit<ComponentProps<"button">, "type"> & { href?: string }) {
  const classes = cn("ui-button shrink-0 gap-1.5 px-3 py-0", FILTER_CONTROL_CLASS, className);
  if (href && !props.disabled) {
    // Everything but button-only attributes carries over, so an icon-only link
    // keeps its aria-label and handlers still run.
    const linkProps = Object.fromEntries(
      Object.entries(props).filter(([key]) => !BUTTON_ONLY_PROPS.has(key)),
    ) as Omit<ComponentProps<"a">, "href">;
    return (
      <ButtonLink {...linkProps} className={classes} href={href}>
        {children}
      </ButtonLink>
    );
  }
  return (
    <Button {...props} className={classes} type="button">
      {children}
    </Button>
  );
}
