import type { ReactNode } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { cn } from "@/lib/utils";

/* --------------------------------------------------------------- stepper */

export type StepperStep = {
  /**
   * Stable identity when a workflow repeats a label ("Review", "Revise",
   * "Review"). Optional: defaults to the position and label.
   */
  key?: string;
  label: string;
  /** One short line under the label: "144 trials finished", "Not started". */
  caption?: ReactNode;
  state: "current" | "done" | "upcoming";
};

/**
 * An ordered workflow across the top of a sheet: done steps are ticked, the
 * current one is marked with `aria-current="step"`. Stacks on narrow screens.
 */
export function Stepper({
  className,
  label,
  steps,
}: {
  className?: string;
  /** Names the workflow: "Route work". */
  label: string;
  steps: readonly StepperStep[];
}) {
  return (
    <ol
      aria-label={label}
      className={cn("flex flex-col p-2 text-[13px] leading-5 sm:flex-row", className)}
    >
      {steps.map((step, index) => (
        <li
          aria-current={step.state === "current" ? "step" : undefined}
          className={cn(
            // The rule is a rounded bar inside the sheet, clear of its corners.
            "relative flex-1 pt-3 pb-2 pl-10 pr-3 text-muted before:absolute before:inset-x-2 before:top-0 before:rounded-full before:border-t-2",
            step.state === "done" && "before:border-viz-good",
            step.state === "current" && "before:border-accent",
            step.state === "upcoming" && "before:border-border",
          )}
          key={step.key === undefined ? `step:${index}:${step.label}` : `key:${step.key}`}
        >
          <span
            aria-hidden="true"
            className={cn(
              "absolute left-2 top-[11px] grid h-[22px] w-[22px] place-items-center rounded-full text-xs font-semibold",
              step.state === "done" && "bg-success-soft text-success",
              step.state === "current" && "bg-accent text-accent-foreground",
              step.state === "upcoming" && "bg-control-muted text-muted",
            )}
          >
            {step.state === "done" ? <CheckIcon className="h-3.5 w-3.5" /> : index + 1}
          </span>
          <strong className="block font-semibold text-foreground">{step.label}</strong>
          {step.state === "done" ? <span className="sr-only">Done. </span> : null}
          {step.caption ? <span>{step.caption}</span> : null}
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------ next steps */

export type NextStep = {
  key?: string;
  /** What to do, as an imperative: "Review 14 waiting artifacts". */
  title: ReactNode;
  /** Why, with the number: "Build stage, oldest 2d 3h". */
  detail?: ReactNode;
  /** Where it goes: one small button or link. */
  action?: ReactNode;
};

/**
 * "What to do next": a ranked, numbered list of follow-ups, each with one
 * action. Use inside a sheet; rows are divided by rules.
 */
export function NextSteps({
  className,
  items,
  label = "What to do next",
}: {
  className?: string;
  items: readonly NextStep[];
  label?: string;
}) {
  return (
    <ol aria-label={label} className={cn("divide-y divide-border", className)}>
      {items.map((item, index) => (
        <li
          className="grid grid-cols-[24px_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 px-4 py-3 sm:grid-cols-[24px_minmax(0,1fr)_auto] sm:px-5"
          key={item.key ?? index}
        >
          <span
            aria-hidden="true"
            className="row-span-2 grid h-[22px] w-[22px] place-items-center rounded-full bg-control-muted text-xs font-semibold text-muted"
          >
            {index + 1}
          </span>
          <strong className="text-sm font-semibold text-foreground">{item.title}</strong>
          {item.detail ? (
            <span className="col-start-2 text-[13px] text-muted">{item.detail}</span>
          ) : null}
          {item.action ? (
            <div className="col-start-2 mt-1.5 flex sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:mt-0">
              {item.action}
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------- fact list */

export type Fact = { label: ReactNode; value: ReactNode };

/**
 * Label/value facts. `grid`: two columns, labels muted (detail pages).
 * `inline`: one wrapping line of "Label **value**" pairs (data health rows).
 */
export function FactList({
  className,
  items,
  layout = "grid",
}: {
  className?: string;
  items: readonly Fact[];
  layout?: "grid" | "inline";
}) {
  if (layout === "inline") {
    return (
      <dl className={cn("flex flex-wrap gap-x-7 gap-y-2 text-[13px] leading-5", className)}>
        {items.map((item, index) => (
          <div className="flex min-w-0 items-baseline gap-1.5" key={index}>
            <dt className="text-muted">{item.label}</dt>
            <dd className="min-w-0 font-semibold text-foreground">{item.value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <dl
      className={cn(
        "grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px] leading-5",
        className,
      )}
    >
      {items.map((item, index) => (
        <div className="contents" key={index}>
          <dt className="text-muted">{item.label}</dt>
          <dd className="min-w-0 wrap-anywhere text-foreground">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
