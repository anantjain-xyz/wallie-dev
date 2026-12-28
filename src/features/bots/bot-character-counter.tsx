import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

/** "12/40" beside a bot field; red once over the limit. */
export function BotCharacterCounter({
  children,
  over,
  ...props
}: Omit<ComponentProps<"p">, "className"> & { over: boolean }) {
  return (
    <p
      {...props}
      className={cn("shrink-0 text-xs tabular-nums", over ? "text-danger" : "text-muted")}
    >
      <span className="sr-only">Characters used: </span>
      {children}
    </p>
  );
}
