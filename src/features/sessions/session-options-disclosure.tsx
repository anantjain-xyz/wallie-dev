import type { ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";

/**
 * Optional New session settings. Below `sm` they collapse behind one "Options" row whose summary
 * names the current choices, so the prompt keeps the space; at `sm` and up the toggle is hidden and
 * the settings always show, exactly as before. The settings stay mounted whether or not they can
 * collapse yet, so refreshed options never remount a field that holds focus or a choice.
 */
export function SessionOptionsDisclosure({
  children,
  collapsible = true,
  id,
  onOpenChange,
  open,
  summary,
}: {
  children: ReactNode;
  /** False while the options are still loading: nothing to summarize, so show them as they are. */
  collapsible?: boolean;
  id: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  summary: string;
}) {
  return (
    <div className="space-y-4 [&:has(>[data-session-options]:empty)]:hidden">
      {collapsible ? (
        <button
          aria-controls={id}
          aria-expanded={open}
          className="flex min-h-11 w-full items-center gap-3 rounded-content border border-border bg-sheet px-3 py-2 text-start sm:hidden"
          onClick={() => onOpenChange(!open)}
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-foreground">Options</span>
            {summary ? (
              <span className="block truncate type-secondary text-muted">{summary}</span>
            ) : null}
          </span>
          <ChevronDownIcon
            className={cn(
              "size-4 shrink-0 text-muted transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      ) : null}
      <div
        className={cn("space-y-4", collapsible && !open && "max-sm:hidden")}
        data-session-options
        id={id}
      >
        {children}
      </div>
    </div>
  );
}
