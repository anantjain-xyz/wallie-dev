import Link from "next/link";
import type { ReactNode } from "react";

import {
  EmptyStateIllustrationGraphic,
  type EmptyStateIllustration,
} from "@/components/ui/empty-state-illustrations";
import { cn } from "@/lib/utils";

/**
 * Shared layout pieces for Factory pages, taken from Runtime & Releases.
 * Server-safe: no hooks, no "use client". The "On this page" list and the
 * pinned bar live in `page-sections-client.tsx`.
 *
 * Page frame: `PageContainer` (1080px) for most pages; pass
 * `className={PAGE_WIDTH_WITH_NAV}` when the page has an "On this page" list,
 * and wrap its body in `SectionNavLayout`.
 */

/** Page width for a page with an "On this page" column; pass to `PageContainer`. */
export const PAGE_WIDTH_WITH_NAV = "max-w-[1240px]";

/**
 * Two columns: the "On this page" list (`nav`, usually `<OnThisPage>`) and the
 * content. The list stacks above the content below the lg breakpoint.
 */
export function SectionNavLayout({ children, nav }: { children: ReactNode; nav: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-8 gap-y-4 lg:grid-cols-[200px_minmax(0,1fr)]">
      {nav}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const countTones = {
  attention: "bg-accent-soft text-accent",
  neutral: "bg-control-muted text-muted",
} as const;

/**
 * A top-level section: title, one sentence, at most one action, then ONE sheet
 * as children. `number` only when the sections are ordered steps; `count` adds
 * a small badge beside the title (`countTone="attention"` when it needs action).
 */
export function ContentSection({
  actions,
  children,
  className,
  count,
  countTone = "neutral",
  description,
  headingId,
  id,
  number,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  count?: number;
  countTone?: keyof typeof countTones;
  description?: ReactNode;
  headingId: string;
  id: string;
  number?: number;
  title: string;
}) {
  return (
    <section aria-labelledby={headingId} className={cn("min-w-0 space-y-4", className)} id={id}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h2
            className="type-section-title flex items-baseline gap-2.5 text-foreground"
            id={headingId}
            tabIndex={-1}
          >
            {number ? (
              <span aria-hidden="true" className="font-mono text-[13px] font-medium text-muted">
                {number}
              </span>
            ) : null}
            <span>{title}</span>
            {count !== undefined ? (
              <>
                {/* Keeps the title and count as separate words in the heading's name. */}{" "}
                <span
                  className={cn(
                    "type-annotation rounded-full px-1.5 py-px font-medium",
                    countTones[countTone],
                  )}
                >
                  {count}
                </span>
              </>
            ) : null}
          </h2>
          {description ? (
            <p className="type-secondary max-w-[65ch] text-muted">{description}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/**
 * A titled block inside a section's sheet: what the fields above resolve to,
 * or a check to run. Never draws its own sheet.
 */
export function SectionPanel({
  actions,
  anchorId,
  children,
  readOnly = false,
  tagline,
  title,
}: {
  actions?: ReactNode;
  anchorId?: string;
  children: ReactNode;
  readOnly?: boolean;
  tagline?: ReactNode;
  title: string;
}) {
  return (
    <section className="min-w-0 space-y-2" id={anchorId}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {tagline ? <p className="type-annotation text-muted">{tagline}</p> : null}
        </div>
        {readOnly || actions ? (
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
            {readOnly ? (
              <span className="type-annotation rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
                Read-only
              </span>
            ) : null}
            {actions}
          </div>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/**
 * One bordered sheet of `ListRow`s (and `ListGroup`s). `header` is the first
 * row (a search form), `footer` the last (paging). `label` names the list for
 * screen readers. With no rows, render an `EmptyState` instead.
 */
export function ListSheet({
  children,
  className,
  empty,
  footer,
  header,
  label,
}: {
  children?: ReactNode;
  className?: string;
  /** Rendered in place of the row list when the sheet has no rows. */
  empty?: ReactNode;
  footer?: ReactNode;
  header?: ReactNode;
  label?: string;
}) {
  const Sheet = label ? "section" : "div";
  return (
    <Sheet aria-label={label} className={cn("ui-sheet min-w-0 divide-y divide-border", className)}>
      {header ? <div className="px-4 py-4 sm:px-5">{header}</div> : null}
      {empty ? empty : <ul className="divide-y divide-border">{children}</ul>}
      {footer ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          {footer}
        </div>
      ) : null}
    </Sheet>
  );
}

/**
 * A labelled run of rows inside a `ListSheet`, e.g. "Read by new sessions · 4 of 8".
 * Put it among (or instead of) the sheet's rows.
 */
export function ListGroup({ children, label }: { children: ReactNode; label: string }) {
  return (
    <li>
      <section aria-label={label}>
        <h3 className="type-label bg-control-hover px-4 py-2.5 text-muted sm:px-5">{label}</h3>
        <ul className="divide-y divide-border">{children}</ul>
      </section>
    </li>
  );
}

/**
 * One row of a `ListSheet`. The name is the row's link (`href`); `status` holds
 * one `Status` pill (plus at most a small badge); `details` are muted lines of
 * facts (wrap identifiers in `<span className="font-mono">`). `trailing` is the
 * row's one next step: a button, or a string rendered as short muted text.
 */
export function ListRow({
  details,
  href,
  id,
  name,
  status,
  trailing,
}: {
  details?: readonly ReactNode[];
  href?: string;
  id?: string;
  name: ReactNode;
  status?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <li
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 sm:px-5"
      id={id}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          {href ? (
            <Link
              className="font-semibold text-foreground wrap-anywhere hover:text-accent"
              href={href}
            >
              {name}
            </Link>
          ) : (
            <span className="font-semibold text-foreground wrap-anywhere">{name}</span>
          )}
          {status}
        </div>
        {details?.map((line, index) => (
          <p className="type-secondary text-muted wrap-anywhere" key={index}>
            {line}
          </p>
        ))}
      </div>
      {typeof trailing === "string" ? (
        <p className="type-secondary shrink-0 text-muted">{trailing}</p>
      ) : trailing ? (
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{trailing}</div>
      ) : null}
    </li>
  );
}

/**
 * The empty state, as its own sheet by default: replace the section's list with
 * it. A centered illustration, one line naming what is missing, one sentence,
 * and the one primary button in `action`. `surface="embedded"` drops its own
 * sheet chrome so it can sit inside an existing card, table, or `ListSheet`.
 * `children` follow below a rule in the same sheet (a preset list, a first
 * form); give them their own padding (`p-4 sm:p-5` or rows).
 */
export function EmptyState({
  action,
  children,
  className,
  density = "default",
  description,
  headingAs = "p",
  id,
  illustration,
  status = false,
  surface = "sheet",
  title,
}: {
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** `compact` tightens spacing and shrinks the graphic for nested sections. */
  density?: "default" | "compact";
  description?: ReactNode;
  /** Semantic element for the title. Defaults to a paragraph. */
  headingAs?: "h2" | "h3" | "p";
  id?: string;
  /** A named illustration preset, or a custom node to render above the title. */
  illustration?: EmptyStateIllustration | ReactNode;
  /** Announces the title text as a live status (e.g. before/after a refresh). */
  status?: boolean;
  /** `sheet` draws its own bordered surface; `embedded` sits inside one. */
  surface?: "sheet" | "embedded";
  title: ReactNode;
}) {
  const TitleTag = headingAs;
  const compact = density === "compact";
  const graphic =
    typeof illustration === "string" ? (
      <EmptyStateIllustrationGraphic
        name={illustration as EmptyStateIllustration}
        size={compact ? "compact" : "default"}
      />
    ) : (
      illustration
    );

  return (
    <div
      className={cn("min-w-0 divide-y divide-border", surface === "sheet" && "ui-sheet", className)}
      id={id}
    >
      <div
        className={cn(
          "flex flex-col items-center text-center",
          compact ? "px-4 py-7 sm:px-6 sm:py-8" : "px-6 py-10 sm:px-8 sm:py-12",
        )}
      >
        {graphic ? <div className="mb-3.5 flex items-center justify-center">{graphic}</div> : null}
        <TitleTag
          className={cn(
            "text-foreground",
            compact ? "text-sm font-semibold" : "text-[15px] font-semibold",
          )}
          role={status ? "status" : undefined}
        >
          {title}
        </TitleTag>
        {description ? (
          <p className="type-secondary mt-1.5 max-w-[46ch] text-muted">{description}</p>
        ) : null}
        {action ? (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/**
 * A blocked step: one line saying what is needed, then a link to where it is
 * provided ("Go to Execution grants", "Open Access"). Keep the step's own
 * button visible and disabled. Place it inside a sheet or row; it has no padding.
 */
export function BlockedNote({
  children,
  className,
  href,
  linkLabel,
}: {
  children: ReactNode;
  className?: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <p className={cn("type-secondary max-w-[65ch] text-muted", className)}>
      {children}{" "}
      <Link className="text-accent underline underline-offset-2" href={href}>
        {linkLabel}
      </Link>
    </p>
  );
}

export type PinnedStatusItem = {
  label: string;
  /** A link, plain text, or text with a badge; pieces sit side by side. */
  value: ReactNode;
  /** `muted` for a resting state ("No unsaved edits"), `warning` for "Unsaved edits". */
  tone?: "default" | "muted" | "warning";
};

const pinnedValueTones = {
  default: "font-medium",
  muted: "text-muted",
  warning: "font-medium text-warning",
} as const;

/**
 * What goes in a `PinnedBar`: what is live, saved and unsaved on the left (keep
 * those three labels), the draft actions on the right. `children` (save
 * results, fields to fix) appear as a second row under a rule.
 */
export function PinnedStatus({
  actions,
  actionsLabel,
  children,
  className,
  id,
  items,
}: {
  actions?: ReactNode;
  /** Names the actions as a group, e.g. "Draft actions". */
  actionsLabel?: string;
  children?: ReactNode;
  className?: string;
  id?: string;
  items: readonly PinnedStatusItem[];
}) {
  return (
    <div className={cn("ui-sheet flex min-w-0 flex-col gap-3 px-4 py-3", className)} id={id}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <dl className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px]">
          {items.map((item) => (
            <div className="flex min-w-0 items-baseline gap-1.5" key={item.label}>
              <dt className="text-muted">{item.label}</dt>
              <dd
                className={cn(
                  "flex min-w-0 flex-wrap items-baseline gap-x-1.5",
                  pinnedValueTones[item.tone ?? "default"],
                )}
              >
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
        {actions ? (
          <div
            aria-label={actionsLabel}
            className="flex flex-wrap items-center gap-2"
            role={actionsLabel ? "group" : undefined}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {children ? (
        <div className="min-w-0 space-y-2 border-t border-border pt-3 empty:hidden">{children}</div>
      ) : null}
    </div>
  );
}
