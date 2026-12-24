"use client";

import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { useRef, type ComponentProps } from "react";
import { createPortal } from "react-dom";

import { GlassPane } from "@/components/ui/glass";
import { useOverlayContainer } from "@/components/ui/portal-root";
import { cn } from "@/lib/utils";

/** Defaults to non-modal so a portaled menu does not hideOthers/inert the app tree. */
export function DropdownMenu({
  modal = false,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root modal={modal} {...props} />;
}

export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;

type DropdownMenuContentProps = Omit<
  ComponentProps<typeof DropdownMenuPrimitive.Content>,
  "aria-label" | "aria-labelledby"
> & {
  label: string;
  /**
   * `popover` (default): anchored to its trigger at every width.
   * `sheet`: below `sm` the menu docks to the bottom of the screen over a backdrop, titled with
   * `label`, with 48px items. Opt in for menus with more than a few items. At `sm` and up it is
   * the unchanged popover.
   */
  presentation?: "popover" | "sheet";
};

/**
 * Backdrop and title row of a menu sheet. The backdrop is a React child of the menu content, so
 * Radix treats a press on it as inside the menu (no click-through on pointerdown) and it closes
 * the menu on click through the menu's own Escape dismissal, which restores focus to the trigger.
 */
function DropdownMenuSheetChrome({ container, label }: { container: HTMLElement; label: string }) {
  return (
    <>
      {createPortal(
        <div
          aria-hidden="true"
          className="ui-popup-sheet-backdrop"
          data-glass-skip=""
          onClick={(event) =>
            event.currentTarget.ownerDocument.dispatchEvent(
              new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
            )
          }
        />,
        container,
      )}
      <div aria-hidden="true" className="ui-popup-sheet-header">
        <span className="ui-popup-sheet-title">{label}</span>
      </div>
    </>
  );
}

export function DropdownMenuContent({
  align = "start",
  children,
  className,
  collisionPadding = 8,
  label,
  onFocus,
  presentation = "popover",
  sideOffset = 6,
  ...props
}: DropdownMenuContentProps) {
  const container = useOverlayContainer();
  const contentRef = useRef<HTMLDivElement>(null);

  if (!container) return null;

  return (
    <DropdownMenuPrimitive.Portal container={container}>
      <DropdownMenuPrimitive.Content
        aria-label={label}
        aria-labelledby={undefined}
        align={align}
        className={cn("ui-menu-content", presentation === "sheet" && "ui-menu-sheet", className)}
        collisionPadding={collisionPadding}
        data-glass-skip=""
        onFocus={(event) => {
          onFocus?.(event);
          if (event.defaultPrevented || event.target !== event.currentTarget) return;

          contentRef.current
            ?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')
            ?.focus();
        }}
        ref={contentRef}
        sideOffset={sideOffset}
        {...props}
      >
        <GlassPane />
        {presentation === "sheet" ? (
          <DropdownMenuSheetChrome container={container} label={label} />
        ) : null}
        <div className="ui-popup-list">{children}</div>
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item>) {
  return <DropdownMenuPrimitive.Item className={cn("ui-menu-item", className)} {...props} />;
}

export function DropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      className={cn(
        "px-3 py-1.5 type-annotation font-semibold uppercase tracking-wide text-muted",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      className={cn("mx-3 my-1 h-px bg-current/15", className)}
      {...props}
    />
  );
}
