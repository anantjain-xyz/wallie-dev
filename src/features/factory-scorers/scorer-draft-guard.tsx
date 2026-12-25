"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";
import { BackLink } from "@/components/ui/back-link";
import { GlassFill } from "@/components/ui/glass";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";

const DraftGuard = createContext<{
  busy: boolean;
  /** Read by navigation guards at the moment they fire. */
  dirty: React.RefObject<boolean>;
  /** The same fact as state, for what shows unsaved edits (pinned bar, "Edited" badge). */
  edited: boolean;
  guard: (action: () => void, trigger?: HTMLElement) => void;
  /** Record whether the draft has unsaved edits; keeps `dirty` and `edited` in step. */
  markDirty: (dirty: boolean) => void;
  /**
   * Set by the form: puts the editor back to its saved values. Runs when edits are
   * discarded, because a link on the same page leaves the form mounted.
   */
  resetDraft: React.RefObject<(() => void) | null>;
  setBusy: (busy: boolean) => void;
} | null>(null);

export function ScorerDraftGuard({ children }: { children: ReactNode }) {
  const dirty = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [edited, setEdited] = useState(false);
  const resetDraft = useRef<(() => void) | null>(null);
  const markDirty = useCallback((value: boolean) => {
    dirty.current = value;
    setEdited(value);
  }, []);

  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  function guard(action: () => void, source?: HTMLElement) {
    if (!dirty.current) {
      action();
      return;
    }
    trigger.current = source ?? (document.activeElement as HTMLElement | null);
    setPending(() => action);
  }

  return (
    <DraftGuard.Provider value={{ busy, dirty, edited, guard, markDirty, resetDraft, setBusy }}>
      {children}
      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent
          title="Discard rubric edits?"
          description="Your changes will be lost."
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel className="ui-button">
              <GlassFill />
              Keep editing
            </AlertDialogCancel>
            <AlertDialogAction
              className="ui-button ui-button-danger"
              onClick={() => {
                resetDraft.current?.();
                markDirty(false);
                pending?.();
              }}
            >
              <GlassFill />
              Discard changes
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </DraftGuard.Provider>
  );
}

export function useScorerDraftGuard() {
  return useContext(DraftGuard);
}

export function ScorerDraftLink({
  back = false,
  href,
  ...props
}: Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & { back?: boolean; href: string }) {
  const draft = useScorerDraftGuard();
  const router = useRouter();
  const { startNavigation, stopNavigation } = useOptionalRouteProgress();
  const DraftLink = back ? BackLink : Link;
  return (
    <DraftLink
      {...props}
      href={href}
      onNavigate={(event) => {
        if (!draft?.dirty.current) return;
        event.preventDefault();
        stopNavigation();
        draft.guard(() => {
          startNavigation(href);
          router.push(href);
        });
      }}
    />
  );
}
