import type { ReactNode } from "react";

/**
 * A completed lifecycle step on an adopted proposal: one receipt line that
 * opens the full record. Native `<details>`, so it needs no client code; the
 * `id` keeps the step's anchor on the always-visible element.
 */
export function ImprovementCollapsedStep({
  children,
  id,
  number,
  status,
  summary,
  title,
}: {
  children: ReactNode;
  id: string;
  number: number;
  status?: ReactNode;
  summary: ReactNode;
  title: string;
}) {
  return (
    <details className="group min-w-0" id={id}>
      <summary className="ui-sheet grid cursor-pointer list-none grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-3 hover:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-5 [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="row-span-2 grid h-[22px] w-[22px] place-items-center rounded-full bg-control-muted text-xs font-semibold text-muted"
        >
          {number}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <strong className="text-sm font-semibold text-foreground">{title}</strong>
          {status}
        </span>
        <span className="row-span-2 text-[13px] font-medium text-foreground underline decoration-border-strong underline-offset-4">
          <span className="group-open:hidden">Show</span>
          <span className="hidden group-open:inline">Hide</span>
        </span>
        <span className="col-start-2 text-[13px] text-muted [overflow-wrap:anywhere]">
          {summary}
        </span>
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}
