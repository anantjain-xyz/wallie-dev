import type { ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";

import styles from "./run-record.module.css";

/**
 * A run-detail section that folds into a native disclosure on phones. Below
 * `sm` it starts closed behind a one-line summary row; from `sm` up the row is
 * hidden and the content always shows, so wider layouts are unchanged. The
 * section's own heading stays in the outline (visually hidden on phones, where
 * the row names it).
 */
export function PhoneFold({
  bodyClassName,
  children,
  summary,
  title,
}: {
  bodyClassName?: string;
  children: ReactNode;
  /** One short line shown beside the title while it is folded: "No budget pinned". */
  summary?: ReactNode;
  title: string;
}) {
  return (
    <details className={styles.fold}>
      <summary className={styles.foldSummary}>
        <span className="shrink-0 text-sm font-semibold text-foreground">{title}</span>{" "}
        <span className="type-secondary min-w-0 flex-1 truncate text-end text-muted">
          {summary}
        </span>
        <ChevronDownIcon className={cn("h-4 w-4 shrink-0 text-muted", styles.foldChevron)} />
      </summary>
      <div className={cn(styles.foldBody, bodyClassName)}>{children}</div>
    </details>
  );
}
