"use client";

import { type ReactNode, type RefObject, useEffect, useRef } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

type DestructiveConfirmationDialogProps = {
  actionDisabled?: boolean;
  actionLabel: string | null;
  /** Use "primary" when the confirmed action is high-impact but removes or revokes nothing. */
  actionTone?: "danger" | "primary";
  cancelLabel?: string;
  children?: ReactNode;
  description: ReactNode;
  errorMessage?: string | null;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pending: boolean;
  pendingLabel: string;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  title: ReactNode;
  trigger?: ReactNode;
};

export function DestructiveConfirmationDialog({
  actionDisabled = false,
  actionLabel,
  actionTone = "danger",
  cancelLabel = "Cancel",
  children,
  description,
  errorMessage,
  initialFocusRef,
  onConfirm,
  onOpenChange,
  open,
  pending,
  pendingLabel,
  restoreFocusRef,
  title,
  trigger,
}: DestructiveConfirmationDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open && actionLabel === null) cancelRef.current?.focus();
  }, [actionLabel, open]);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!pending) onOpenChange(nextOpen);
      }}
    >
      {trigger ? <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger> : null}
      <AlertDialogContent
        aria-busy={pending || undefined}
        className="max-w-md"
        description={description}
        dismissible={!pending}
        onCloseAutoFocus={
          restoreFocusRef
            ? (event) => {
                event.preventDefault();
                const target = restoreFocusRef.current;
                if (target?.isConnected) {
                  target.focus();
                }
              }
            : undefined
        }
        onOpenAutoFocus={
          initialFocusRef
            ? (event) => {
                event.preventDefault();
                initialFocusRef.current?.focus();
              }
            : undefined
        }
        title={title}
      >
        {children}
        {errorMessage ? (
          <div
            className="mt-4 rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-sm text-danger"
            role="alert"
          >
            {errorMessage}
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button className="ui-button min-h-9" disabled={pending} ref={cancelRef} type="button">
              {cancelLabel}
            </Button>
          </AlertDialogCancel>
          {actionLabel ? (
            <Button
              className={`${actionTone === "primary" ? "ui-button-primary" : "ui-button-danger"} min-h-9`}
              disabled={pending || actionDisabled}
              onClick={onConfirm}
              type="button"
            >
              {pending ? pendingLabel : actionLabel}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
