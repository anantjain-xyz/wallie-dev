import { useId, type ReactNode } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { XIcon } from "@/components/shared/icons/x-icon";
import { cn } from "@/lib/utils";

export type VerdictTone = "bad" | "good" | "neutral" | "warn";

const glyphs: Record<VerdictTone, string> = {
  bad: "bg-danger-soft text-danger",
  good: "bg-success-soft text-success",
  neutral: "bg-accent-soft text-accent",
  warn: "bg-warning-soft text-warning",
};

function DefaultGlyph({ tone }: { tone: VerdictTone }) {
  if (tone === "good") return <CheckIcon className="h-4 w-4" />;
  if (tone === "bad") return <XIcon className="h-3.5 w-3.5" />;
  return <span>{tone === "warn" ? "!" : "i"}</span>;
}

/**
 * The neutral verdict's "i" in its circle, on its own: marks a note that
 * explains something. Decorative; size it with `className`.
 */
export function InfoGlyph({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold",
        glyphs.neutral,
        className,
      )}
    >
      i
    </span>
  );
}

export type VerdictProps = {
  /** good: the answer is reassuring; warn: needs attention; bad: something failed; neutral: information. */
  tone?: VerdictTone;
  /** One sentence with the number in it. */
  headline: ReactNode;
  /** One supporting sentence: where, why, since when. */
  detail?: ReactNode;
  /** The single next action: one primary button or link. */
  action?: ReactNode;
  /**
   * The numbered variant (Improvements): shows this count in the glyph, in the
   * accent colour, e.g. 5 proposals waiting. Use with `tone="neutral"`.
   */
  count?: number;
  /** Heading level of the headline. Default 2 (it sits directly under the page title). */
  headingLevel?: 2 | 3;
  className?: string;
};

/**
 * The page's answer, directly under the filter row: a one-sentence headline,
 * one supporting sentence and at most one action. At most one per page.
 */
export function Verdict({
  action,
  className,
  count,
  detail,
  headingLevel = 2,
  headline,
  tone = "neutral",
}: VerdictProps) {
  const headingId = useId();
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-1 rounded-content border border-border bg-sheet px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:px-5",
        className,
      )}
      data-tone={tone}
    >
      <span
        aria-hidden="true"
        className={cn(
          "row-span-2 grid h-7 w-7 place-items-center self-start rounded-full text-sm font-bold tabular-nums sm:self-center",
          count !== undefined ? glyphs.neutral : glyphs[tone],
        )}
      >
        {count !== undefined ? count : <DefaultGlyph tone={tone} />}
      </span>
      <Heading
        className="text-[15px] font-semibold leading-[22px] text-foreground text-pretty"
        id={headingId}
      >
        {headline}
      </Heading>
      {detail ? (
        <p className="col-start-2 text-[13px] leading-5 text-muted text-pretty">{detail}</p>
      ) : null}
      {action ? (
        <div className="col-span-2 mt-2 flex flex-wrap gap-2 sm:col-span-1 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:mt-0">
          {action}
        </div>
      ) : null}
    </section>
  );
}
