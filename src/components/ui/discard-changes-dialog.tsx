"use client";

import { useCallback, useState, type ReactNode, type RefObject } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { GlassFill } from "@/components/ui/glass";

export type DiscardChangesRequest = {
  /** Danger action label, e.g. "Discard and leave". */
  actionLabel: string;
  description: ReactNode;
  /** Runs after the person confirms; carries out the navigation or switch that was held. */
  onDiscard: () => void;
  /** What gets focus once the dialog closes, when that is not what had it before. */
  restoreFocusRef?: RefObject<HTMLElement | null>;
  title: ReactNode;
};

/**
 * Unsaved-changes confirmation as an `AlertDialog`, for guards that would otherwise reach for
 * `window.confirm`. The guard holds the navigation, calls `confirmDiscard`, and the held action
 * runs from `onDiscard` only when the person picks the danger action. Render `dialog` once.
 */
export function useDiscardChangesDialog() {
  const [request, setRequest] = useState<DiscardChangesRequest | null>(null);
  const [open, setOpen] = useState(false);

  const confirmDiscard = useCallback((next: DiscardChangesRequest) => {
    setRequest(next);
    setOpen(true);
  }, []);

  const dialog = (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {request ? (
        <AlertDialogContent
          description={request.description}
          onCloseAutoFocus={(event) => {
            if (!request.restoreFocusRef) return;
            event.preventDefault();
            request.restoreFocusRef.current?.focus();
          }}
          title={request.title}
        >
          <AlertDialogFooter className="flex-wrap">
            <AlertDialogCancel className="ui-button">
              <GlassFill />
              Keep editing
            </AlertDialogCancel>
            <AlertDialogAction
              className="ui-button-danger"
              onClick={() => {
                setOpen(false);
                request.onDiscard();
              }}
            >
              <GlassFill />
              {request.actionLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );

  return { confirmDiscard, dialog };
}
