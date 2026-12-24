"use client";

import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import { useState, type ComponentProps, type ReactNode } from "react";

import {
  DIALOG_SHEET_CLASS,
  DialogSheetHandle,
  dialogSheetContentClassName,
} from "@/components/ui/dialog";
import { GlassPane } from "@/components/ui/glass";
import { ModalOverlayContainerProvider, useOverlayContainer } from "@/components/ui/portal-root";
import { cn } from "@/lib/utils";

export const AlertDialog = AlertDialogPrimitive.Root;
export const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
export const AlertDialogCancel = AlertDialogPrimitive.Cancel;
export const AlertDialogAction = AlertDialogPrimitive.Action;

type AlertDialogContentProps = Omit<
  ComponentProps<typeof AlertDialogPrimitive.Content>,
  "aria-describedby" | "aria-labelledby" | "title"
> & {
  description: ReactNode;
  dismissible?: boolean;
  title: ReactNode;
};

/**
 * Centred alert dialog at `sm` and up; below `sm` a bottom action sheet (grab handle, scrollable
 * body, `AlertDialogFooter` stacked full width with the action above Cancel).
 */
export function AlertDialogContent({
  children,
  className,
  description,
  dismissible = true,
  onEscapeKeyDown,
  title,
  ...props
}: AlertDialogContentProps) {
  const container = useOverlayContainer();
  const [modalContainer, setModalContainer] = useState<HTMLDivElement | null>(null);

  if (!container) return null;

  return (
    <AlertDialogPrimitive.Portal container={container}>
      <AlertDialogPrimitive.Overlay className="ui-overlay-backdrop" data-glass-skip="" />
      <AlertDialogPrimitive.Content
        className={cn("ui-dialog-content", dialogSheetContentClassName(true), className)}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event);
          if (!dismissible) event.preventDefault();
        }}
        data-glass-skip=""
        {...props}
        ref={setModalContainer}
      >
        <GlassPane />
        <ModalOverlayContainerProvider container={modalContainer}>
          <DialogSheetHandle />
          <header className={cn("shrink-0 space-y-1.5", DIALOG_SHEET_CLASS.header)}>
            <AlertDialogPrimitive.Title className="text-base font-semibold text-foreground">
              {title}
            </AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-sm leading-6 text-muted">
              {description}
            </AlertDialogPrimitive.Description>
          </header>
          <div className={cn("ui-dialog-body mt-4 max-sm:mt-0", DIALOG_SHEET_CLASS.body)}>
            {children}
          </div>
        </ModalOverlayContainerProvider>
      </AlertDialogPrimitive.Content>
    </AlertDialogPrimitive.Portal>
  );
}

/** Below `sm`: sticky, stacked full width, last child (the action) on top and Cancel below it. */
export function AlertDialogFooter({ className, ...props }: ComponentProps<"footer">) {
  return (
    <footer
      className={cn(
        "mt-6 flex justify-end gap-2 max-sm:mt-4",
        DIALOG_SHEET_CLASS.footer,
        className,
      )}
      {...props}
    />
  );
}
