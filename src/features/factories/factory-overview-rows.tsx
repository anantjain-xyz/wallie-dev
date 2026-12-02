import Link from "next/link";
import type { ReactNode } from "react";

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

/** One numbered step of the setup checklist: title, status, one line, and its button if current. */
export function OverviewSetupStep({
  action,
  description,
  number,
  status,
  title,
}: {
  action?: ReactNode;
  description: ReactNode;
  number: number;
  status?: ReactNode;
  title: string;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4">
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
          <p className="type-secondary max-w-[65ch] text-muted">{description}</p>
        </div>
      </div>
      {action}
    </li>
  );
}
