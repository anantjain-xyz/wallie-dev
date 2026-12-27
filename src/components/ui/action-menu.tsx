"use client";

import { forwardRef, type ReactNode } from "react";

import { MoreIcon } from "@/components/shared/icons/more-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type ActionMenuProps = {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  label: string;
};

/**
 * The single overflow-menu trigger used by feature rows and provider cards.
 * Non-modal so a portaled menu does not hideOthers/inert the app tree.
 * Its visible tooltip supplements the button's accessible name.
 */
export const ActionMenu = forwardRef<HTMLButtonElement, ActionMenuProps>(function ActionMenu(
  { children, className, disabled = false, label },
  ref,
) {
  return (
    <DropdownMenu modal={false}>
      <Tooltip content={label}>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={label}
            className={cn("ui-icon-button", className)}
            disabled={disabled}
            ref={ref}
            type="button"
          >
            <MoreIcon className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" label={label}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
