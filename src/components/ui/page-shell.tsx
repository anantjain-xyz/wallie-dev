import type { HTMLAttributes, ReactNode } from "react";

import { CopyableValue, type CopyableValueProps } from "@/components/ui/copyable-value";
import { cn } from "@/lib/utils";

/**
 * Precision Console layout vocabulary. Canvas comes from the page, `ui-sheet`
 * is the sole routine content surface class, and floating overlay primitives
 * live in their dedicated modules. Rules and spacing subdivide a sheet; never
 * nest `ui-sheet` surfaces.
 */

type PageContainerProps = {
  children: ReactNode;
  className?: string;
};

export function PageContainer({ children, className }: PageContainerProps) {
  return (
    <div className={cn("mx-auto max-w-[1080px] px-4 pb-24 pt-4 sm:px-8 sm:pt-10", className)}>
      {children}
    </div>
  );
}

export const PAGE_HEADER_TITLE_CLASS = "type-page-title break-words";

/**
 * Below sm the header is one wrapping flex row: the title grows from an 8rem
 * basis so a primary action sits beside it while it fits, and an actions slot
 * with nothing visible on phones adds no row. Eyebrow and description take
 * full rows, the description after the actions.
 */
const PHONE_TITLE_ITEM_CLASS = "max-sm:min-w-0 max-sm:flex-[1_1_8rem]";
const PHONE_FULL_ROW_CLASS = "max-sm:basis-full";

type PageHeaderProps = {
  actions?: ReactNode;
  /**
   * Keep actions in a dedicated right-hand column from sm up. On phones,
   * actions share the title row when they fit and wrap below it otherwise.
   */
  actionsRightOnDesktop?: boolean;
  className?: string;
  description?: ReactNode;
  eyebrow?: ReactNode;
  /**
   * When true, eyebrow renders without uppercase/tracking treatment. Useful when
   * the eyebrow is a back link that should read naturally.
   */
  eyebrowAsPlain?: boolean;
  title: ReactNode;
  /**
   * When true, render `title` as-is instead of wrapping it in the default `<h1>`.
   * Use when the title needs adjacent controls (e.g. inline editing) that must
   * stay outside the heading so the heading's accessible name is only its text.
   * The caller is responsible for rendering its own heading.
   */
  titleAsChild?: boolean;
};

export function PageHeader({
  actions,
  actionsRightOnDesktop = false,
  className,
  description,
  eyebrow,
  eyebrowAsPlain = false,
  title,
  titleAsChild = false,
}: PageHeaderProps) {
  const eyebrowContent = eyebrow ? (
    <div
      className={cn(
        eyebrowAsPlain
          ? "type-label text-muted"
          : "type-label uppercase tracking-[0.08em] text-muted",
        PHONE_FULL_ROW_CLASS,
        actionsRightOnDesktop && "sm:col-span-2",
      )}
    >
      {eyebrow}
    </div>
  ) : null;
  const titleContent = (
    <>
      {titleAsChild ? (
        <div className={PHONE_TITLE_ITEM_CLASS}>{title}</div>
      ) : (
        <h1 className={cn(PAGE_HEADER_TITLE_CLASS, PHONE_TITLE_ITEM_CLASS)}>{title}</h1>
      )}
      {description ? (
        <p
          className={cn(
            "type-body max-w-2xl text-muted",
            PHONE_FULL_ROW_CLASS,
            "max-sm:order-last max-sm:text-[0.8125rem] max-sm:leading-5",
          )}
        >
          {description}
        </p>
      ) : null}
    </>
  );

  return (
    <header
      className={cn(
        "mb-4 items-start gap-x-6 gap-y-3 max-sm:items-center max-sm:gap-x-3 sm:mb-10",
        actionsRightOnDesktop
          ? "flex flex-wrap sm:grid sm:grid-cols-[minmax(0,1fr)_auto]"
          : "flex flex-wrap justify-between",
        className,
      )}
    >
      {actionsRightOnDesktop ? (
        <>
          {eyebrowContent}
          <div className="min-w-0 max-sm:contents sm:space-y-2">{titleContent}</div>
        </>
      ) : (
        <div className="min-w-0 max-sm:contents sm:space-y-2">
          {eyebrowContent}
          {titleContent}
        </div>
      )}
      {actions ? (
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center gap-2 max-sm:max-w-full",
            actionsRightOnDesktop && "sm:justify-self-end",
          )}
        >
          {actions}
        </div>
      ) : null}
    </header>
  );
}

type CommandBarProps = HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
};

export function CommandBar({ children, className, ...props }: CommandBarProps) {
  return (
    <div className={cn("ui-command-bar", className)} {...props}>
      {children}
    </div>
  );
}

type MetadataListProps = HTMLAttributes<HTMLDListElement> & {
  children: ReactNode;
  variant?: "table" | "compact";
};

export function MetadataList({
  children,
  className,
  variant = "table",
  ...props
}: MetadataListProps) {
  return (
    <dl
      className={cn(
        "ui-metadata-list",
        variant === "compact" && "ui-metadata-list-compact",
        className,
      )}
      {...props}
    >
      {children}
    </dl>
  );
}

type MetadataItemProps = HTMLAttributes<HTMLDivElement> & {
  label: ReactNode;
  monospace?: boolean;
} & (
    | { value: ReactNode; copyValue?: never; copyLabel?: never; truncate?: never }
    | {
        value?: string;
        copyValue: string;
        copyLabel?: string;
        truncate?: CopyableValueProps["truncate"];
      }
  );

export function MetadataItem({
  className,
  label,
  monospace,
  value,
  copyValue,
  copyLabel,
  truncate,
  ...props
}: MetadataItemProps) {
  return (
    <div className={cn("ui-metadata-item", className)} {...props}>
      <dt className="ui-metadata-term">{label}</dt>
      <dd className={cn("ui-metadata-value", monospace && "font-mono")}>
        {copyValue === undefined ? (
          value
        ) : (
          <CopyableValue
            displayValue={value}
            label={copyLabel ?? (typeof label === "string" ? label : "Value")}
            monospace={monospace}
            truncate={truncate}
            value={copyValue}
          />
        )}
      </dd>
    </div>
  );
}

type PageSectionProps = {
  actions?: ReactNode;
  anchorId?: string;
  children: ReactNode;
  className?: string;
  statusBadge?: ReactNode;
  tagline?: ReactNode;
  title: string;
};

export function PageSection({
  actions,
  anchorId,
  children,
  className,
  statusBadge,
  tagline,
  title,
}: PageSectionProps) {
  return (
    <section id={anchorId} className={cn("scroll-mt-8", className)}>
      <header className="settings-section-header mb-6">
        <div className="min-w-0 space-y-1">
          <h2 className="type-section-title">{title}</h2>
          {tagline ? <p className="type-secondary text-muted">{tagline}</p> : null}
        </div>
        {statusBadge || actions ? (
          <div className="flex shrink-0 items-center gap-2">
            {statusBadge}
            {actions}
          </div>
        ) : null}
      </header>
      <div>{children}</div>
    </section>
  );
}
