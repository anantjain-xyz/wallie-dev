"use client";

import { type ReactNode, useId, useRef, useState } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { Button } from "@/components/ui/button";

export function WorkspaceRosterActions({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  return (
    <div
      className="justify-self-end text-end"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || !event.currentTarget.contains(event.target as Node))
          return;
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <Button
        aria-controls={id}
        aria-expanded={open}
        aria-label={`Actions for ${label}`}
        className="ui-button min-h-11 gap-2 sm:min-h-9"
        onClick={() => setOpen(!open)}
        ref={trigger}
        type="button"
      >
        Actions <ChevronDownIcon className={open ? "rotate-180" : undefined} />
      </Button>
      <div
        className={
          open
            ? "mt-2 flex flex-wrap justify-end gap-2 [&>button]:min-h-11 sm:[&>button]:min-h-9"
            : undefined
        }
        hidden={!open}
        id={id}
      >
        {children}
      </div>
    </div>
  );
}
