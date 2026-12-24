import Link from "next/link";
import type { ReactNode } from "react";

import { Delta, type DeltaProps } from "@/components/insights/stat-tiles";
import { InfoGlyph } from "@/components/insights/verdict";
import { ArrowRightIcon } from "@/components/shared/icons/arrow-right-icon";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { ButtonLink } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { DisclosureHashReveal } from "./analytics-disclosure-reveal";

import type { AnalyticsLabels } from "./analytics-labels";
import type { Periods } from "./analytics-model";
import type { AnalyticsQuery } from "./analytics-query";
import type { AnalyticsHref } from "./analytics-view-shared";

/*
 * Small layout pieces the Insights kit doesn't have, shared by the Analytics
 * sections: a sheet footer, a titled block inside a sheet, label | mark |
 * value | change rows, and the "How these numbers are measured" note.
 */

export const linkClass =
  "rounded-content text-foreground underline decoration-border-strong underline-offset-4 hover:text-accent hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export function TextLink({
  children,
  className,
  href,
}: {
  children: ReactNode;
  className?: string;
  href: string;
}) {
  return (
    <Link className={cn(linkClass, className)} href={href} prefetch={false}>
      {children}
    </Link>
  );
}

/** A link styled as a secondary button, for the one action a sheet note offers. */
export function NoteButtonLink({
  children,
  className,
  href,
}: {
  children: ReactNode;
  className?: string;
  href: string;
}) {
  return (
    <ButtonLink
      className={cn(
        "ui-button inline-flex h-8 items-center bg-transparent px-3 text-[13px] whitespace-nowrap hover:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
      href={href}
      prefetch={false}
    >
      {children}
    </ButtonLink>
  );
}

/**
 * A heading's text as a link to the evidence behind it, with a trailing
 * arrow. The arrow is decorative, so the link's name is the heading text.
 */
export function TitleLink({ children, href }: { children: ReactNode; href: string }) {
  return (
    <Link
      className="group/title inline-flex items-center gap-1 rounded-content hover:text-accent focus-visible:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      href={href}
      prefetch={false}
    >
      {children}
      <ArrowRightIcon className="size-3.5 shrink-0 text-muted transition-colors group-hover/title:text-accent group-focus-visible/title:text-accent motion-reduce:transition-none" />
    </Link>
  );
}

/** The last row of a sheet: one sentence of context, then links. */
export function SheetFoot({ children, links }: { children?: ReactNode; links?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-4 py-3 text-[13px] leading-5 text-muted sm:px-5">
      {children ? <div className="min-w-0 max-w-[75ch]">{children}</div> : <span />}
      {links ? <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{links}</div> : null}
    </div>
  );
}

/** A titled block inside a sheet. */
export function Panel({
  aside,
  caption,
  children,
  className,
  href,
  id,
  title,
}: {
  aside?: ReactNode;
  caption?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Makes the title a link to the evidence behind the block. */
  href?: string;
  id?: string;
  title: string;
}) {
  return (
    <section aria-label={title} className={cn("min-w-0 space-y-3 p-4 sm:p-5", className)} id={id}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">
            {href ? <TitleLink href={href}>{title}</TitleLink> : title}
          </h3>
          {caption ? <p className="text-xs leading-5 text-muted">{caption}</p> : null}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

export type ValuePair = {
  key: string;
  label: ReactNode;
  sublabel?: ReactNode;
  mark: ReactNode;
  value: ReactNode;
  delta?: DeltaProps | null;
};

/** Label | mark | value | change, one row per measure (before-and-after dumbbells). */
export function ValuePairs({ label, rows }: { label: string; rows: readonly ValuePair[] }) {
  return (
    <dl
      aria-label={label}
      className="grid grid-cols-[minmax(0,max-content)_minmax(72px,1fr)_max-content_minmax(3.5rem,max-content)] items-center gap-x-4 gap-y-3 text-[13px] leading-5"
    >
      {rows.map((row) => (
        <div className="contents" key={row.key}>
          <dt className="min-w-0">
            {row.label}
            {row.sublabel ? <span className="block text-xs text-muted">{row.sublabel}</span> : null}
          </dt>
          <dd className="min-w-0">{row.mark}</dd>
          <dd className="text-right font-semibold tabular-nums">{row.value}</dd>
          <dd className="min-w-0">{row.delta ? <Delta {...row.delta} /> : null}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The last row of a sheet: a closed note on how its numbers are measured. */
export function MeasureNote({ children }: { children: ReactNode }) {
  return (
    <details className="group/measure border-t border-border text-[13px] leading-5 text-muted">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-foreground hover:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2! focus-visible:outline-accent sm:px-5 [&::-webkit-details-marker]:hidden">
        <InfoGlyph className="size-5 text-xs" />
        <span className="min-w-0 flex-1">How these numbers are measured</span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted transition-transform group-open/measure:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="space-y-1.5 px-4 pb-3 sm:px-5">{children}</div>
    </details>
  );
}

/** A note inside a sheet that says why something is missing and what fills it. */
export function SheetNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="space-y-2 p-4 sm:p-5">
      <p className="type-secondary max-w-[65ch] text-muted">{children}</p>
      {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

/*
 * Phones get a native disclosure; from sm up the summary row is hidden and
 * the content always shows, so wide screens render the section as before.
 * Browsers without ::details-content keep the working disclosure on every
 * width instead of hiding a closed section.
 */
const disclosureClass = cn(
  "group/disclosure min-w-0",
  // The summary row carries the title on phones; the heading stays for assistive tech.
  "max-sm:[&>section>header_h2]:sr-only max-sm:[&>section]:scroll-mt-14",
  "sm:supports-[selector(::details-content)]:details-content:[content-visibility:visible]",
);

const disclosureSummaryClass =
  "flex min-h-13 cursor-pointer list-none items-center gap-3 rounded-content py-1 [&::-webkit-details-marker]:hidden sm:supports-[selector(::details-content)]:hidden";

/**
 * A section that collapses to its title and a one-line summary on phones.
 * `defaultOpen` sections start open on every width.
 */
export function SectionDisclosure({
  children,
  defaultOpen = false,
  summary,
  title,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
  /** One line that stands in for the section while it is closed. */
  summary: ReactNode;
  title: string;
}) {
  return (
    <details className={disclosureClass} open={defaultOpen || undefined}>
      <summary className={disclosureSummaryClass}>
        <span className="min-w-0 flex-1">
          <span className="type-section-title block">{title}</span>
          <span className="type-secondary block truncate text-muted group-open/disclosure:hidden">
            {summary}
          </span>
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted transition-transform group-open/disclosure:rotate-180 motion-reduce:transition-none" />
      </summary>
      <DisclosureHashReveal />
      {children}
    </details>
  );
}

/** A tile's note as a summary line: no closing full stop. */
export function summaryNote(note: string | undefined, fallback: string) {
  return (note ?? fallback).replace(/\.$/, "");
}

export type AnalyticsSectionProps = {
  periods: Periods;
  query: AnalyticsQuery;
  /** A link to the evidence behind a number (the focused view). */
  href: AnalyticsHref;
  /** A link to this page with some filters changed, e.g. the breakdown attribute. */
  fieldsHref: (
    changes: Partial<Record<"compare" | "dimension" | "environment" | "from" | "to", string>>,
  ) => string;
  labels: AnalyticsLabels;
};
