"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";

import { XIcon } from "@/components/shared/icons/x-icon";
import { ModalOverlayContainerProvider, useOverlayContainer } from "@/components/ui/portal-root";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

/**
 * Class names of the bottom-sheet presentation. They only take effect below the `sm` breakpoint
 * (640px); at `sm` and up a sheet renders exactly like the centred dialog. Exported so other
 * overlay primitives can reuse the same chrome.
 */
export const DIALOG_SHEET_CLASS = {
  body: "ui-dialog-sheet-body",
  close: "ui-dialog-sheet-close",
  content: "ui-dialog-sheet",
  footer: "ui-dialog-sheet-footer",
  handle: "ui-dialog-sheet-handle",
  header: "ui-dialog-sheet-header",
} as const;

/** Width guards so caller width utilities (`max-w-md`, `w-[..]`) cannot narrow a phone sheet. */
const SHEET_WIDTH_CLASS = "max-sm:w-full max-sm:max-w-none";

const DialogSheetContext = createContext(false);

/** Whether the nearest dialog content presents as a bottom sheet below `sm`. */
export function useDialogSheet() {
  return useContext(DialogSheetContext);
}

/** Decorative grab handle drawn at the top of a sheet below `sm`; hidden at `sm` and up. */
export function DialogSheetHandle() {
  return <div aria-hidden="true" className={DIALOG_SHEET_CLASS.handle} />;
}

export function dialogSheetContentClassName(sheet: boolean) {
  return sheet ? cn(DIALOG_SHEET_CLASS.content, SHEET_WIDTH_CLASS) : undefined;
}

type DialogContentProps = Omit<
  ComponentProps<typeof DialogPrimitive.Content>,
  "aria-describedby" | "aria-labelledby" | "title"
> & {
  bodyClassName?: string;
  closeLabel?: string;
  description?: ReactNode;
  dismissible?: boolean;
  "data-wallie-shortcuts-dialog"?: string;
  hideCloseButton?: boolean;
  title: ReactNode;
  /**
   * `navigation`: full-height side drawer.
   * `sheet`: bottom sheet below `sm` (grab handle, 44px close, scrollable body, sticky
   * `DialogFooter`, keyboard- and safe-area-aware); the unchanged centred dialog at `sm` and up.
   */
  variant?: "navigation" | "sheet";
};

export function DialogContent({
  bodyClassName,
  children,
  className,
  closeLabel = "Close dialog",
  description,
  dismissible = true,
  hideCloseButton = false,
  onEscapeKeyDown,
  onPointerDownOutside,
  title,
  variant,
  ...props
}: DialogContentProps) {
  const container = useOverlayContainer();
  const [modalContainer, setModalContainer] = useState<HTMLDivElement | null>(null);

  if (!container) return null;

  const sheet = variant === "sheet";
  const descriptionProps = description ? {} : { "aria-describedby": undefined };

  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Overlay className="ui-overlay-backdrop" />
      <DialogPrimitive.Content
        className={cn(
          variant === "navigation" ? "ui-nav-sheet-content" : "ui-dialog-content",
          dialogSheetContentClassName(sheet),
          className,
        )}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event);
          if (!dismissible) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          onPointerDownOutside?.(event);
          if (!dismissible) event.preventDefault();
        }}
        {...descriptionProps}
        {...props}
        ref={setModalContainer}
      >
        <DialogSheetContext.Provider value={sheet}>
          <ModalOverlayContainerProvider container={modalContainer}>
            {sheet ? <DialogSheetHandle /> : null}
            <header className={cn("shrink-0 space-y-1.5 pr-8", sheet && DIALOG_SHEET_CLASS.header)}>
              <DialogPrimitive.Title className="text-base font-semibold text-foreground">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-sm leading-6 text-muted">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </header>
            <div
              className={cn(
                "mt-5",
                sheet && cn(DIALOG_SHEET_CLASS.body, "max-sm:mt-0"),
                bodyClassName,
              )}
            >
              {children}
            </div>
            {!hideCloseButton && dismissible ? (
              <DialogPrimitive.Close
                aria-label={closeLabel}
                className={cn(
                  "ui-dialog-close",
                  sheet && DIALOG_SHEET_CLASS.close,
                  variant === "navigation" &&
                    "top-[max(0.25rem,env(safe-area-inset-top))] min-h-11 min-w-11",
                )}
              >
                <XIcon />
              </DialogPrimitive.Close>
            ) : null}
          </ModalOverlayContainerProvider>
        </DialogSheetContext.Provider>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/**
 * Action row. Inside a `variant="sheet"` dialog below `sm` it sticks to the bottom of the
 * scrollable body and stacks its children full width, last child (the primary action) on top.
 */
export function DialogFooter({ className, ...props }: ComponentProps<"footer">) {
  const sheet = useDialogSheet();
  return (
    <footer
      className={cn(
        "mt-6 flex justify-end gap-2",
        sheet && cn(DIALOG_SHEET_CLASS.footer, "max-sm:mt-4"),
        className,
      )}
      {...props}
    />
  );
}
