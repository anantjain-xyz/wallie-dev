import type { HTMLAttributes } from "react";

import { cn } from "@/lib/utils";

type SpinnerProps = {
  label?: string;
} & HTMLAttributes<HTMLSpanElement>;

export function Spinner({ className, label, ...props }: SpinnerProps) {
  return (
    <span
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn(
        "inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent",
        className,
      )}
      role={label ? "status" : undefined}
      {...props}
    />
  );
}
