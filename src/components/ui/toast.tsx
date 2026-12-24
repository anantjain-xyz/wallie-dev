"use client";

import * as ToastPrimitive from "@radix-ui/react-toast";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";

import { Wallie } from "@/components/shared/wallie";
import { XIcon } from "@/components/shared/icons/x-icon";
import { GlassPane } from "@/components/ui/glass";
import { useAnnouncementContainer, useOverlayContainer } from "@/components/ui/portal-root";
import { cn } from "@/lib/utils";

export type ToastPriority = "polite" | "assertive";
export type ToastTone = "neutral" | "success" | "danger";

export type ToastInput = {
  action?: {
    altText?: string;
    label: string;
    onClick: () => void;
  };
  description?: ReactNode;
  duration?: number;
  onDismiss?: () => void;
  priority?: ToastPriority;
  title: ReactNode;
  tone?: ToastTone;
};

/** `open` turns false on dismissal; the record stays until the toast finishes leaving. */
type ToastRecord = ToastInput & { id: number; open: boolean };
type ToastContextValue = {
  dismissToast: (id: number) => void;
  pushToast: (toast: ToastInput) => number;
};

const ToastContext = createContext<ToastContextValue | null>(null);
const optionalToastContext: ToastContextValue = {
  dismissToast: () => undefined,
  pushToast: () => 0,
};
let toastId = 0;
/** Toasts move up as others arrive and follow a swipe: each takes a picture of the page with room to spare. */
const TOAST_SLACK = { fixedWidth: true, x: 96, y: 240 };

export function useToast() {
  const context = useContext(ToastContext);

  if (!context) throw new Error("useToast must be used within OverlayProvider");

  return context;
}

/** Allows leaf screens to remain independently renderable in server/component tests. */
export function useOptionalToast() {
  return useContext(ToastContext) ?? optionalToastContext;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const announcementContainer = useAnnouncementContainer();
  const overlayContainer = useOverlayContainer();
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const dismissToast = useCallback((id: number) => {
    setToasts((current) =>
      current.map((toast) => (toast.id === id && toast.open ? { ...toast, open: false } : toast)),
    );
  }, []);
  const pushToast = useCallback((toast: ToastInput) => {
    const id = ++toastId;
    setToasts((current) => [...current, { ...toast, id, open: true }]);
    return id;
  }, []);
  // Radix keeps a closed toast's element mounted through its exit animation; drop the record
  // once that element unmounts. One stable ref per toast, so re-renders never detach it early.
  const unmountRefs = useRef(new Map<number, RefCallback<HTMLLIElement>>());
  const unmountRef = (id: number) => {
    let ref = unmountRefs.current.get(id);
    if (!ref) {
      ref = (node) => {
        if (!node) return;
        return () => {
          unmountRefs.current.delete(id);
          setToasts((current) => current.filter((toast) => toast.id !== id || toast.open));
        };
      };
      unmountRefs.current.set(id, ref);
    }
    return ref;
  };
  const context = useMemo(() => ({ dismissToast, pushToast }), [dismissToast, pushToast]);

  return (
    <ToastContext value={context}>
      <ToastPrimitive.Provider
        announcerContainer={announcementContainer ?? undefined}
        duration={5000}
        swipeDirection="right"
      >
        {children}
        {overlayContainer
          ? createPortal(
              <>
                {toasts.map((toast) => (
                  <ToastPrimitive.Root
                    className={cn("ui-toast", `ui-toast-${toast.tone ?? "neutral"}`)}
                    duration={toast.duration}
                    key={toast.id}
                    onOpenChange={(open) => {
                      if (!open) {
                        dismissToast(toast.id);
                        toast.onDismiss?.();
                      }
                    }}
                    open={toast.open}
                    ref={unmountRef(toast.id)}
                    type={toast.priority === "assertive" ? "foreground" : "background"}
                  >
                    <GlassPane slack={TOAST_SLACK} />
                    <div className="flex min-w-0 gap-2.5">
                      {toast.tone === "success" || toast.tone === "danger" ? (
                        <span
                          className="ui-success-mark -my-1 inline-block shrink-0"
                          data-toast-wallie={toast.tone}
                        >
                          <Wallie
                            mood={toast.tone === "success" ? "happy" : "concerned"}
                            className="block h-8 w-[35px] text-accent"
                          />
                        </span>
                      ) : null}
                      <div className="min-w-0 flex-1">
                        <ToastPrimitive.Title className="text-sm font-semibold text-foreground">
                          {toast.title}
                        </ToastPrimitive.Title>
                        {toast.description ? (
                          <ToastPrimitive.Description className="mt-1 text-sm leading-5 text-muted">
                            {toast.description}
                          </ToastPrimitive.Description>
                        ) : null}
                        {toast.action ? (
                          <ToastPrimitive.Action
                            altText={toast.action.altText ?? toast.action.label}
                            asChild
                          >
                            <button
                              className="ui-toast-action"
                              onClick={toast.action.onClick}
                              type="button"
                            >
                              {toast.action.label}
                            </button>
                          </ToastPrimitive.Action>
                        ) : null}
                      </div>
                    </div>
                    <ToastPrimitive.Close
                      aria-label="Dismiss notification"
                      className="ui-toast-close"
                    >
                      <XIcon />
                    </ToastPrimitive.Close>
                  </ToastPrimitive.Root>
                ))}
                <ToastPrimitive.Viewport
                  aria-label="Notifications"
                  className="ui-toast-viewport"
                  data-glass-skip=""
                />
              </>,
              overlayContainer,
            )
          : null}
      </ToastPrimitive.Provider>
    </ToastContext>
  );
}
