"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import { XIcon } from "@/components/shared/icons/x-icon";
import { GlassPane } from "@/components/ui/glass";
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

/**
 * Viewports wide enough for `variant="drawer"` to dock beside the page (Tailwind `md`). Keep in
 * step with the `48rem` media queries that style `.ui-drawer-content` and its page offset.
 */
const DRAWER_DOCK_QUERY = "(min-width: 48rem)";
/** Set on the root element while a drawer is docked, so the page can make room for it. */
const DRAWER_DOCKED_ROOT_ATTRIBUTE = "data-wallie-drawer-docked";

let dockedDrawerCount = 0;

function subscribeToDrawerDock(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const media = window.matchMedia(DRAWER_DOCK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function drawerDockSnapshot() {
  return typeof window.matchMedia === "function" && window.matchMedia(DRAWER_DOCK_QUERY).matches;
}

/**
 * Whether a `variant="drawer"` dialog docks beside the page on this viewport instead of
 * presenting as a modal sheet. Callers use it to adapt focus and copy to the two presentations.
 */
export function useDialogDrawerDocked() {
  return useSyncExternalStore(subscribeToDrawerDock, drawerDockSnapshot, () => false);
}

const DialogSheetContext = createContext(false);
const DialogDrawerDockedContext = createContext(false);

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
   * `drawer`: for work done while reading the page. From `md` up it docks to the inline-end
   * edge and the page moves over, stays scrollable and stays interactive: no backdrop, no
   * focus trap, and Escape closes it only from inside. Below `md` it is exactly a `sheet`.
   */
  variant?: "drawer" | "navigation" | "sheet";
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
  const drawerDocked = useDialogDrawerDocked();

  if (!container) return null;

  if (variant === "drawer" && drawerDocked) {
    return (
      <DockedDrawerContent
        bodyClassName={bodyClassName}
        className={className}
        closeLabel={closeLabel}
        container={container}
        description={description}
        dismissible={dismissible}
        hideCloseButton={hideCloseButton}
        onEscapeKeyDown={onEscapeKeyDown}
        title={title}
        {...props}
      >
        {children}
      </DockedDrawerContent>
    );
  }

  const sheet = variant === "sheet" || variant === "drawer";
  const descriptionProps = description ? {} : { "aria-describedby": undefined };

  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Overlay className="ui-overlay-backdrop" data-glass-skip="" />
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
        data-glass-skip=""
        {...descriptionProps}
        {...props}
        ref={setModalContainer}
      >
        <GlassPane />
        <DialogSheetContext.Provider value={sheet}>
          <ModalOverlayContainerProvider container={modalContainer}>
            {sheet ? <DialogSheetHandle /> : null}
            <header className={cn("shrink-0 space-y-1.5 pr-8", sheet && DIALOG_SHEET_CLASS.header)}>
              <DialogPrimitive.Title className="text-base font-semibold text-foreground [overflow-wrap:anywhere]">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-sm leading-6 text-muted [overflow-wrap:anywhere]">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </header>
            <div
              className={cn(
                variant === "navigation" ? "mt-5" : "ui-dialog-body mt-4",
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

type DockedDrawerContentProps = Omit<DialogContentProps, "variant"> & {
  container: HTMLElement;
};

const MODAL_ONLY_CONTENT_PROPS = [
  "asChild",
  "forceMount",
  "onFocusOutside",
  "onInteractOutside",
  "onPointerDownOutside",
] as const;

/**
 * The docked presentation of `variant="drawer"`. It is a non-modal dialog, so it does not use
 * Radix's dismissable layer: that closes on Escape from anywhere on the page and swallows the
 * key, which would take Escape away from whatever the reader is doing beside the drawer.
 */
function DockedDrawerContent({
  bodyClassName,
  children,
  className,
  closeLabel,
  container,
  description,
  dismissible = true,
  hideCloseButton,
  onCloseAutoFocus,
  onEscapeKeyDown,
  onKeyDown,
  onOpenAutoFocus,
  title,
  ...radixProps
}: DockedDrawerContentProps) {
  const titleId = useId();
  const descriptionId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // Nothing outside a docked drawer dismisses it, so the outside-interaction hooks do not apply.
  const props: Partial<typeof radixProps> = { ...radixProps };
  for (const key of MODAL_ONLY_CONTENT_PROPS) delete props[key];

  return (
    <DialogPrimitive.Portal container={container}>
      <div
        {...props}
        aria-describedby={description ? descriptionId : undefined}
        aria-labelledby={titleId}
        className={cn("ui-drawer-content", className)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key !== "Escape" || event.defaultPrevented) return;
          onEscapeKeyDown?.(event.nativeEvent);
          if (event.nativeEvent.defaultPrevented || !dismissible) return;
          event.preventDefault();
          closeRef.current?.click();
        }}
        ref={contentRef}
        data-glass-skip=""
        data-wallie-docked-drawer=""
        role="dialog"
        tabIndex={-1}
      >
        <DockedDrawerLifecycle
          contentRef={contentRef}
          onCloseAutoFocus={onCloseAutoFocus}
          onOpenAutoFocus={onOpenAutoFocus}
        />
        <DialogDrawerDockedContext.Provider value={true}>
          <header className="ui-drawer-header">
            <h2
              className="text-base font-semibold text-foreground [overflow-wrap:anywhere]"
              id={titleId}
            >
              {title}
            </h2>
            {description ? (
              <p
                className="text-sm leading-6 text-muted [overflow-wrap:anywhere]"
                id={descriptionId}
              >
                {description}
              </p>
            ) : null}
          </header>
          <div className={cn("ui-drawer-body", bodyClassName)}>{children}</div>
        </DialogDrawerDockedContext.Provider>
        {!hideCloseButton && dismissible ? (
          <DialogPrimitive.Close aria-label={closeLabel} className="ui-dialog-close">
            <XIcon />
          </DialogPrimitive.Close>
        ) : null}
        {/* Routes Escape through the dialog root's own `onOpenChange`. */}
        <DialogPrimitive.Close aria-hidden="true" hidden ref={closeRef} tabIndex={-1} />
      </div>
    </DialogPrimitive.Portal>
  );
}

/** Focus hand-off and page offset for a docked drawer, tied to its time in the document. */
function DockedDrawerLifecycle({
  contentRef,
  onCloseAutoFocus,
  onOpenAutoFocus,
}: {
  contentRef: RefObject<HTMLDivElement | null>;
  onCloseAutoFocus?: (event: Event) => void;
  onOpenAutoFocus?: (event: Event) => void;
}) {
  const handlers = useRef({ onCloseAutoFocus, onOpenAutoFocus });
  useLayoutEffect(() => {
    handlers.current = { onCloseAutoFocus, onOpenAutoFocus };
  });

  useLayoutEffect(() => {
    const root = document.documentElement;
    dockedDrawerCount += 1;
    root.setAttribute(DRAWER_DOCKED_ROOT_ATTRIBUTE, "");
    return () => {
      dockedDrawerCount -= 1;
      if (dockedDrawerCount === 0) root.removeAttribute(DRAWER_DOCKED_ROOT_ATTRIBUTE);
    };
  }, []);

  useLayoutEffect(() => {
    const content = contentRef.current;
    const previous = document.activeElement;
    return () => {
      const hadFocus = Boolean(content?.contains(document.activeElement));
      // Deferred so a development-only effect replay, which leaves the drawer in place, is a no-op.
      setTimeout(() => {
        if (content?.isConnected) return;
        // The reader moved on to something beside the drawer: leave focus with them.
        if (!hadFocus && document.activeElement && document.activeElement !== document.body) return;
        const event = new Event("wallie.drawer.close", { cancelable: true });
        handlers.current.onCloseAutoFocus?.(event);
        if (!event.defaultPrevented && previous instanceof HTMLElement)
          previous.focus({ preventScroll: true });
      }, 0);
    };
  }, [contentRef]);

  useEffect(() => {
    const event = new Event("wallie.drawer.open", { cancelable: true });
    handlers.current.onOpenAutoFocus?.(event);
    if (!event.defaultPrevented) contentRef.current?.focus({ preventScroll: true });
  }, [contentRef]);

  return null;
}

/**
 * Action row. Inside a `variant="sheet"` dialog below `sm` it sticks to the bottom of the
 * scrollable body and stacks its children full width, last child (the primary action) on top.
 * Inside a docked drawer it stays in reach at the bottom of the scrolling body.
 */
export function DialogFooter({ className, ...props }: ComponentProps<"footer">) {
  const sheet = useDialogSheet();
  const drawerDocked = useContext(DialogDrawerDockedContext);
  return (
    <footer
      className={cn(
        "mt-6 flex justify-end gap-2",
        sheet && cn(DIALOG_SHEET_CLASS.footer, "max-sm:mt-4"),
        drawerDocked && "ui-drawer-footer",
        className,
      )}
      {...props}
    />
  );
}
