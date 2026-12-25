"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { flushSync } from "react-dom";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";
import { BackLink } from "@/components/ui/back-link";
import { GlassFill } from "@/components/ui/glass";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import {
  isSameFactoryPageLink,
  usePageLeaveGuard,
} from "@/features/factories/use-factory-page-leave-guard";

const DraftGuard = createContext<{
  busy: boolean;
  /** Read by navigation guards at the moment they fire. */
  dirty: React.RefObject<boolean>;
  /** The same fact as state, for what shows unsaved edits (pinned bar, "Edited" badge). */
  edited: boolean;
  guard: (action: () => void, trigger?: HTMLElement | null) => void;
  /** The browser Back warning; the form shows it above its message. */
  historyNotice: string;
  /** Record whether the draft has unsaved edits; keeps `dirty` and `edited` in step. */
  markDirty: (dirty: boolean) => void;
  /**
   * Set by the form: puts the editor back to its saved values. Runs when edits are
   * discarded, because a link on the same page leaves the form mounted.
   */
  resetDraft: React.RefObject<(() => void) | null>;
  setBusy: (busy: boolean) => void;
} | null>(null);

export function ScorerDraftGuard({
  children,
  factoryId,
}: {
  children: ReactNode;
  factoryId: string;
}) {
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

  function guard(action: () => void, source?: HTMLElement | null) {
    if (!dirty.current) {
      action();
      return;
    }
    trigger.current = source ?? (document.activeElement as HTMLElement | null);
    setPending(() => action);
  }

  const historyNotice = usePageLeaveGuard(edited, {
    confirmLeave: guard,
    // One scorer keeps its form for every revision and filter; the new-scorer form is only on
    // the scorers page while a preset is chosen.
    keepsEdits: (destination) =>
      isSameFactoryPageLink(destination, factoryId) &&
      destination.searchParams.has("preset") ===
        new URLSearchParams(window.location.search).has("preset"),
  });

  return (
    <DraftGuard.Provider
      value={{
        busy,
        dirty,
        edited,
        guard,
        historyNotice,
        markDirty,
        resetDraft,
        setBusy,
      }}
    >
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
                // A held reload fires `beforeunload` before the next render.
                flushSync(() => {
                  resetDraft.current?.();
                  markDirty(false);
                });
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
