"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";

const DraftContext = createContext<{
  dirty: RefObject<boolean>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
} | null>(null);

export function AgentDirectoryDraftScope({ children }: { children: ReactNode }) {
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  return (
    <DraftContext.Provider value={{ busy, dirty: dirtyRef, setBusy }}>
      {children}
    </DraftContext.Provider>
  );
}

export function useDirectoryDraftStatus(dirty: boolean, busy = false) {
  const { dirty: statusRef, setBusy } = useContext(DraftContext) ?? {};
  useLayoutEffect(() => {
    if (statusRef) statusRef.current = dirty;
    return () => {
      if (statusRef) statusRef.current = false;
    };
  }, [statusRef, dirty]);
  useLayoutEffect(() => {
    setBusy?.(busy);
    return () => setBusy?.(false);
  }, [setBusy, busy]);
}

export function AgentDirectoryFactorySelector({
  factories,
  selectedValue,
}: {
  factories: readonly FactorySelectionOption[];
  selectedValue: string;
}) {
  const draft = useContext(DraftContext);
  const trigger = useRef<HTMLButtonElement>(null);
  const { confirmDiscard, dialog } = useDiscardChangesDialog();

  function guard(navigate: () => void, label?: string) {
    if (!draft?.dirty.current) {
      navigate();
      return;
    }
    confirmDiscard({
      actionLabel: label ? "Discard and switch" : "Discard and leave",
      description: `${label ? `Switching to ${label}` : "Leaving this page"} will discard your unsaved agent draft.`,
      onDiscard: navigate,
      restoreFocusRef: trigger,
      title: label ? "Switch factories without saving?" : "Leave without saving?",
    });
  }

  return (
    <>
      <div className="min-w-0">
        <FactorySelector
          factories={factories}
          manageDisabled={draft?.busy}
          onManage={guard}
          onSwitch={guard}
          resetParams={["q", "new"]}
          selectedValue={selectedValue}
          triggerRef={trigger}
        />
      </div>
      {dialog}
    </>
  );
}
