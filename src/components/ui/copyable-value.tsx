"use client";

import { useEffect, useRef, useState } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { CopyIcon } from "@/components/shared/icons/copy-icon";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type CopyableValueProps = {
  value: string;
  label: string;
  displayValue?: string;
  monospace?: boolean;
  truncate?: "end" | "middle" | "none";
  className?: string;
};

const feedbackDurationMs = 1800;

export function CopyableValue({
  value,
  label,
  displayValue = value,
  monospace = true,
  truncate = "end",
  className,
}: CopyableValueProps) {
  const [feedback, setFeedback] = useState<{ value: string; status: "copied" | "failed" }>();
  const mounted = useRef(false);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    if (pending.current) return;
    pending.current = true;
    try {
      await navigator.clipboard.writeText(value);
      if (!mounted.current) return;
      clearTimeout(timer.current);
      setFeedback({ value, status: "copied" });
      timer.current = setTimeout(() => setFeedback(undefined), feedbackDurationMs);
    } catch {
      if (!mounted.current) return;
      clearTimeout(timer.current);
      setFeedback({ value, status: "failed" });
    } finally {
      pending.current = false;
    }
  }

  const status = feedback?.value === value ? feedback.status : undefined;
  const name = label.replace(/^[A-Z](?=[a-z])/u, (first) => first.toLowerCase());
  const Value = monospace ? "code" : "span";
  const text =
    truncate === "middle" && displayValue.length > 32
      ? `${displayValue.slice(0, 19)}…${displayValue.slice(-12)}`
      : displayValue;

  return (
    <span className={cn("inline-block min-w-0 max-w-full align-baseline", className)}>
      <Tooltip
        content={
          <>
            <span className={cn("block wrap-anywhere", monospace && "font-mono")}>{value}</span>
            <span>{status === "copied" ? "Copied" : "Click to copy"}</span>
          </>
        }
      >
        <button
          aria-label={`Copy ${name}: ${text}`}
          className="ui-copyable-value group/copy"
          onClick={() => void copy()}
          type="button"
        >
          <Value
            className={cn("min-w-0", truncate === "none" ? "wrap-anywhere" : "truncate")}
            translate="no"
          >
            {text}
          </Value>
          {status === "copied" ? (
            <CheckIcon className="size-3 shrink-0 text-success" />
          ) : (
            <CopyIcon className="size-3 shrink-0 text-muted group-hover/copy:text-foreground group-focus-visible/copy:text-foreground" />
          )}
        </button>
      </Tooltip>
      <span className={status === "failed" ? "block text-danger" : "sr-only"} role="status">
        {status === "copied"
          ? `${label} copied.`
          : status === "failed"
            ? `Couldn’t copy ${name}. Select and copy it manually below.`
            : ""}
      </span>
      {status === "failed" && (
        <input
          aria-label={`${label} for manual copy`}
          className={cn("ui-input mt-1 min-w-0", monospace && "font-mono")}
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          value={value}
        />
      )}
    </span>
  );
}
