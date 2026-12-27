import type { ReactNode } from "react";

/** One titled state on a gallery page; `frame` (a height class) puts it in a sheet of that height. */
export function Scenario({
  title,
  children,
  frame,
}: {
  title: string;
  children: ReactNode;
  frame?: string;
}) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <h2 className="type-section-title">{title}</h2>
      {frame ? <div className={`ui-sheet ${frame}`}>{children}</div> : children}
    </section>
  );
}
