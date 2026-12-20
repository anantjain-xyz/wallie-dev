"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";

import { BOT_JOB_MAX_CHARACTERS, normalizeBotJob, type BotJobProblem } from "@/lib/bots/appearance";
import { cn } from "@/lib/utils";

/** The job's counter appears this close to the limit, so a short job reads without numbers. */
export const BOT_JOB_COUNTER_FROM = BOT_JOB_MAX_CHARACTERS - 100;

/** "512/600" once the job is near the limit; null before. Counts what the server stores. */
export function botJobCounter(text: string) {
  const length = Array.from(normalizeBotJob(text)).length;
  if (length < BOT_JOB_COUNTER_FROM) return null;
  return { text: `${length}/${BOT_JOB_MAX_CHARACTERS}`, over: length > BOT_JOB_MAX_CHARACTERS };
}

export function botJobProblemCopy(problem: BotJobProblem, text: string) {
  switch (problem) {
    case "too_long": {
      const over = Array.from(normalizeBotJob(text)).length - BOT_JOB_MAX_CHARACTERS;
      return over === 1
        ? "Shorten the job by 1 character."
        : `Shorten the job by ${over} characters.`;
    }
    case "control_characters":
      return "Remove tabs or hidden control characters from the job.";
    case "invisible_characters":
      return "Remove invisible formatting characters (such as zero-width spaces).";
  }
}

function scrollParent(element: HTMLElement) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * A textarea that grows with its text between `minRows` and `maxRows`. Browsers with
 * `field-sizing` do it in CSS; elsewhere it is measured before paint, keeping the scroll
 * position of the container around it so the page does not jump while typing.
 */
export function BotAutoGrowTextarea({
  className,
  maxRows = 12,
  minRows = 2,
  style,
  value,
  ...props
}: Omit<ComponentProps<"textarea">, "value"> & {
  maxRows?: number;
  minRows?: number;
  value: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    const parent = scrollParent(element);
    const top = parent?.scrollTop ?? 0;
    element.style.height = "auto";
    const border = element.offsetHeight - element.clientHeight;
    element.style.height = `${element.scrollHeight + border}px`;
    if (parent) parent.scrollTop = top;
  }, [value]);
  return (
    <textarea
      {...props}
      className={cn("ui-textarea block w-full resize-none [field-sizing:content]", className)}
      ref={ref}
      // Inline: the phone target rule would otherwise override a min-height class.
      style={{
        minHeight: `calc(${minRows}lh + 1.5rem + 2px)`,
        maxHeight: `calc(${maxRows}lh + 1.5rem + 2px)`,
        ...style,
      }}
      value={value}
    />
  );
}
