import type { ReactNode, Ref } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function EvidenceDisclosureButton({
  children,
  controls,
  expanded,
  onClick,
  ref,
  standalone = false,
}: {
  children: ReactNode;
  controls: string;
  expanded: boolean;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
  standalone?: boolean;
}) {
  const shared = {
    "aria-controls": controls,
    "aria-expanded": expanded,
    onClick,
    ref,
    type: "button",
  } as const;
  if (standalone)
    return (
      <Button className="ui-button min-h-11 max-w-full" {...shared}>
        {children}
      </Button>
    );
  // A row in a list of evidence kinds: `Button` would draw glass on it.
  return (
    <button
      className="type-body flex min-h-11 w-full items-center justify-between gap-3 rounded-content px-1.5 py-2 text-start font-semibold hover:bg-control-muted"
      {...shared}
    >
      <span>{children}</span>
      <ChevronDownIcon
        className={cn("size-4 shrink-0 text-muted", !expanded && "-rotate-90 rtl:rotate-90")}
      />
    </button>
  );
}
