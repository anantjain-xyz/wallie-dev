import type { ReactNode } from "react";

import { formatUtcTimestamp } from "@/components/shared/time-format";
import { cn } from "@/lib/utils";

import styles from "./run-record.module.css";

/** The one list every recorded run line is drawn in. */
export function TranscriptList({ children, label }: { children: ReactNode; label: string }) {
  return (
    <ol aria-label={label} className={cn("mt-3 divide-y divide-border", styles.trace)}>
      {children}
    </ol>
  );
}

export function TranscriptRow({
  causationSequence = null,
  code = false,
  createdAt,
  label,
  output = false,
  sequence,
  text,
  truncated = false,
}: {
  causationSequence?: number | null;
  code?: boolean;
  createdAt: string;
  label: string;
  /**
   * Tool input or output: on phones its long lines scroll inside a bounded block
   * instead of wrapping into a column of fragments.
   */
  output?: boolean;
  sequence?: number;
  text?: string;
  truncated?: boolean;
}) {
  return (
    <li className="min-w-0 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="type-label min-w-0 font-semibold text-foreground [overflow-wrap:anywhere]">
          {label}
        </span>
        {sequence !== undefined ? (
          <span className="type-annotation text-muted">#{sequence}</span>
        ) : null}
        {causationSequence !== null ? (
          <span className="type-annotation text-muted">From #{causationSequence}</span>
        ) : null}
        <time className="type-annotation text-muted" dateTime={createdAt}>
          {formatUtcTimestamp(createdAt)}
        </time>
        {truncated ? <span className="type-annotation text-warning">Shortened</span> : null}
      </div>
      {text ? (
        <p
          className={cn(
            "type-body mt-1 max-w-[70ch] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
            output &&
              "max-sm:max-h-60 max-sm:overflow-auto max-sm:rounded-content max-sm:bg-control-hover max-sm:p-2 max-sm:font-mono max-sm:text-[13px] max-sm:leading-5 max-sm:whitespace-pre max-sm:[overflow-wrap:normal]",
          )}
        >
          {code ? (
            <code className="type-code" translate="no">
              {text}
            </code>
          ) : (
            text
          )}
        </p>
      ) : null}
    </li>
  );
}
