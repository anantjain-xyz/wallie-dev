import type { ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { EmptyState } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type { WorkspaceUsageData } from "@/features/settings/data";
import { SettingsDisclosure } from "@/features/settings/settings-disclosure";
import type { FlashMessage } from "@/features/settings/settings-types";
import { cn } from "@/lib/utils";

// One locale and zone, because the server and the browser must render the same first markup.
export const dateFormatter = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  year: "numeric",
});

/**
 * Shared heading styles inside a settings `Section`. Every outline section is an
 * h2 (`type-section-title`); headings inside it are h3s, and headings inside
 * those are h4s. Use these instead of one-off sizes.
 */
export const settingsSubheadingClass = "type-body font-semibold text-foreground";
export const settingsMinorHeadingClass = "type-secondary font-semibold text-foreground";

/** A panel inside a settings `Section`, matching the Default factory and Verify setup boxes. */
export const settingsSubsectionClass = "ui-sheet min-w-0 space-y-4 p-4 sm:p-5";

export const interactiveLinkClass =
  "font-semibold text-foreground transition-colors duration-150 hover:text-accent focus-visible:rounded-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30";

/**
 * Makes a settings `Section` collapse to a summary row below `sm`; from `sm` up
 * it renders exactly like a plain section. Use it for the leaf sections of a
 * long Settings or Workspace page, not for group headings that contain other sections.
 */
export type SectionDisclosure = {
  /** The current value or state shown in the collapsed row ("Connected", "2 repositories"). */
  summary?: ReactNode;
  /** A short call to attention shown as a pill in the row ("Unsaved changes"). */
  attention?: string;
  /** Opens the section on phones, e.g. while it has errors or unsaved edits. */
  open?: boolean;
};

export function Section({
  actions,
  anchorId,
  children,
  className,
  disclosure,
  heading: Heading = "h2",
  statusBadge,
  tagline,
  title,
}: {
  actions?: ReactNode;
  anchorId?: string;
  children: ReactNode;
  className?: string;
  disclosure?: SectionDisclosure;
  heading?: "h2" | "h3";
  statusBadge?: ReactNode;
  tagline?: ReactNode;
  title: string;
}) {
  const header = (
    <header
      className={cn("settings-section-header mb-4", disclosure && "settings-disclosure-header")}
    >
      <div className="min-w-0 space-y-1">
        <Heading
          className={cn(
            "text-pretty break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            Heading === "h2" ? "type-section-title" : settingsSubheadingClass,
            disclosure && "settings-disclosure-heading",
          )}
          data-settings-heading={anchorId ? "" : undefined}
          tabIndex={anchorId ? -1 : undefined}
        >
          {title}
        </Heading>
        {tagline ? <p className="type-secondary break-words text-muted">{tagline}</p> : null}
      </div>
      {statusBadge || actions ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {statusBadge}
          {actions}
        </div>
      ) : null}
    </header>
  );

  if (!disclosure) {
    return (
      <section className={cn("min-w-0 scroll-mt-4", className)} id={anchorId}>
        {header}
        {children}
      </section>
    );
  }

  return (
    <section
      className={cn("settings-disclosure-section min-w-0 scroll-mt-4", className)}
      id={anchorId}
    >
      <SettingsDisclosure
        open={disclosure.open}
        summary={
          <summary className="settings-disclosure-summary">
            <span className="min-w-0 flex-1">
              <span className="type-body block break-words font-semibold text-foreground">
                {title}
              </span>
              {disclosure.summary ? (
                <span className="type-secondary block truncate text-muted">
                  {disclosure.summary}
                </span>
              ) : null}
            </span>
            {disclosure.attention ? (
              <Status compact label={disclosure.attention} value="needs_attention" />
            ) : null}
            <ChevronDownIcon className="shrink-0 text-muted transition-transform duration-150 group-open/disclosure:rotate-180 motion-reduce:transition-none" />
          </summary>
        }
      >
        {header}
        {children}
      </SettingsDisclosure>
    </section>
  );
}

export function toneClass(kind: FlashMessage["kind"]) {
  switch (kind) {
    case "error":
      return "border-danger/20 bg-danger-soft text-danger";
    case "info":
      return "border-accent/20 bg-accent-soft text-accent";
    default:
      return "border-success/20 bg-success-soft text-success";
  }
}

export function InlineActionMessage({
  className = "",
  message,
}: {
  className?: string;
  message: FlashMessage | null;
}) {
  if (!message) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className={`rounded-content border px-3 py-2 text-[13px] leading-5 ${toneClass(message.kind)} ${className}`}
      role={message.kind === "error" ? "alert" : "status"}
    >
      {message.text}
    </div>
  );
}

export function ConfigState({ missingKeys, title }: { missingKeys: string[]; title: string }) {
  if (missingKeys.length === 0) {
    return null;
  }

  return (
    <div className="space-y-1 rounded-content border border-warning/20 bg-warning-soft px-4 py-3 text-sm leading-6 text-warning">
      <p className="font-semibold">{title}</p>
      <p>Missing env vars: {missingKeys.join(", ")}</p>
    </div>
  );
}

const runCount = new Intl.NumberFormat();
const tokenCount = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const usdCost = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });

function UsageCell({
  label,
  lead,
  note,
  value,
}: {
  label: string;
  lead?: boolean;
  note?: string;
  value: string;
}) {
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-1 px-3 py-3 sm:px-4", lead && "bg-control-hover")}
    >
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd
        className={cn(
          "break-words text-[20px] leading-tight font-semibold tabular-nums text-foreground",
          lead && "text-2xl",
        )}
      >
        {value}
      </dd>
      {note ? <dd className="text-xs text-muted">{note}</dd> : null}
    </div>
  );
}

function metricNote(
  unavailable: boolean,
  estimated: boolean,
  hasKnownValue: boolean,
): string | undefined {
  if (unavailable && !hasKnownValue) return "No reliable usage data";
  if (unavailable && estimated) return "Partial total with estimates.";
  if (unavailable) return "Partial total. Some runs have no usage data.";
  if (estimated) return "Includes estimates";
  return undefined;
}

export function UsageSummary({ usage }: { usage: WorkspaceUsageData }) {
  const empty = usage.totalRuns === 0 && !usage.tokensUnavailable && !usage.costUnavailable;
  if (empty) {
    return (
      <EmptyState
        density="compact"
        description="Usage appears here once a session starts its first run."
        illustration="runs-idle"
        title="No runs have started yet"
      />
    );
  }
  const input =
    usage.totalInputTokens === null
      ? "Unavailable"
      : `${tokenCount.format(usage.totalInputTokens)}${usage.tokensUnavailable ? "+" : ""}`;
  const output =
    usage.totalOutputTokens === null
      ? "Unavailable"
      : `${tokenCount.format(usage.totalOutputTokens)}${usage.tokensUnavailable ? "+" : ""}`;
  const cost =
    usage.totalCostUsd === null
      ? "Unavailable"
      : `${usdCost.format(usage.totalCostUsd)}${usage.costUnavailable ? "+" : ""}`;
  return (
    <dl className="ui-sheet grid grid-cols-2 sm:grid-cols-[1fr_1fr_1fr_1.15fr] [&>div]:-mt-px [&>div]:-ml-px [&>div]:border-t [&>div]:border-l [&>div]:border-border">
      <UsageCell label="Runs started" lead value={runCount.format(usage.totalRuns)} />
      <UsageCell
        label="Input tokens"
        note={metricNote(
          usage.tokensUnavailable,
          usage.hasEstimatedTokens,
          usage.totalInputTokens !== null,
        )}
        value={input}
      />
      <UsageCell
        label="Output tokens"
        note={metricNote(
          usage.tokensUnavailable,
          usage.hasEstimatedTokens,
          usage.totalOutputTokens !== null,
        )}
        value={output}
      />
      <UsageCell
        label="Run cost (USD)"
        note={metricNote(
          usage.costUnavailable,
          usage.hasEstimatedCost,
          usage.totalCostUsd !== null,
        )}
        value={cost}
      />
    </dl>
  );
}
