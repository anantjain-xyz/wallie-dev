import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Overview-only rows. The shared `ListRow` puts the status beside the name;
 * Overview reads as a table of tabs (name, what is set up, one status), so its
 * rows keep the name in a fixed column and make the whole row the link.
 */

/** One tab of the Factory sub-navigation: the name links to it, the row is clickable. */
export function OverviewLinkRow({
  details,
  href,
  label,
  status,
}: {
  details: readonly ReactNode[];
  href: string;
  label: string;
  status?: ReactNode;
}) {
  return (
    <li className="relative grid gap-x-6 gap-y-1 p-4 hover:bg-control-hover sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:items-baseline">
      <Link
        className="w-fit text-sm font-semibold text-foreground underline decoration-border-strong underline-offset-4 after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        href={href}
        prefetch={false}
      >
        {label}
      </Link>
      <div className="min-w-0 space-y-1">
        {details.map((line, index) => (
          // Plain text stays under the row link's overlay, so it opens the tab too.
          // A link inside a line must be `relative` to sit above that overlay.
          <p className="type-secondary text-muted wrap-anywhere" key={index}>
            {line}
          </p>
        ))}
      </div>
      {status ? (
        <div className="w-fit sm:self-center sm:justify-self-end">{status}</div>
      ) : (
        <span className="hidden sm:block" />
      )}
    </li>
  );
}

/**
 * One numbered step of the setup checklist: title, status, one line, and its button if current.
 * Below `sm` only the `current` step keeps its description; the others are one
 * line each, with `note` (why it can't start yet) in place of the description.
 */
export function OverviewSetupStep({
  action,
  current = false,
  description,
  note,
  number,
  status,
  title,
}: {
  action?: ReactNode;
  current?: boolean;
  description: ReactNode;
  /** Phone-only, a few words: why this step cannot be done yet. */
  note?: string;
  number: number;
  status?: ReactNode;
  title: string;
}) {
  return (
    <li
      aria-current={current ? "step" : undefined}
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4",
        !current && "max-sm:flex-nowrap max-sm:py-3",
      )}
    >
      <div className="flex min-w-0 items-baseline gap-3">
        <span
          aria-hidden="true"
          className="w-3 shrink-0 font-mono text-[13px] font-medium text-muted"
        >
          {number}
        </span>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              <span className="sr-only">Step {number}: </span>
              {title}
            </h3>
            {status}
          </div>
          <p className={cn("type-secondary max-w-[65ch] text-muted", !current && "max-sm:hidden")}>
            {description}
          </p>
        </div>
      </div>
      {note && !current ? (
        <p className="type-secondary min-w-0 text-right text-muted sm:hidden">{note}</p>
      ) : null}
      {action ? <div className="flex shrink-0 max-sm:w-full max-sm:*:w-full">{action}</div> : null}
    </li>
  );
}
