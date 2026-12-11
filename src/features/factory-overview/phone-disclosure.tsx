import type { ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";

/**
 * Collapsed below `sm`, written out from `sm` up, with the same markup for
 * every viewport (no JS, no hydration branch).
 *
 * It is a native `<details>`: below `sm` the `<summary>` is a one-line
 * disclosure (title plus a state summary). From `sm` up, where the browser can
 * style `::details-content`, the summary is hidden and the content is shown
 * whether or not the element is open, so desktop renders exactly the children.
 * Browsers without `::details-content` keep the summary from `sm` up, so the
 * content always stays reachable.
 */
export function PhoneDisclosure({
  children,
  className,
  summary,
  summaryClassName,
  title,
}: {
  children: ReactNode;
  className?: string;
  /** One line of state under the title; truncated to fit. */
  summary?: ReactNode;
  summaryClassName?: string;
  title: ReactNode;
}) {
  return (
    <details
      className={cn(
        "group/phone-disclosure min-w-0 sm:details-content:[content-visibility:visible]",
        className,
      )}
    >
      <summary
        className={cn(
          "flex min-h-[60px] cursor-pointer list-none items-center gap-3 px-4 py-2 [&::-webkit-details-marker]:hidden",
          "supports-[selector(::details-content)]:sm:hidden",
          summaryClassName,
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold text-foreground">{title}</span>
          {summary ? (
            <span className="type-secondary block truncate text-muted">{summary}</span>
          ) : null}
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted transition-transform group-open/phone-disclosure:rotate-180 motion-reduce:transition-none" />
      </summary>
      {children}
    </details>
  );
}
