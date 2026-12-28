"use client";

import { useRef } from "react";

import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import {
  FactorySelector,
  type FactorySelectorSelection,
} from "@/features/factories/factory-selector";

export function FactoryDefinitionSwitch({
  disabled,
  dirty,
  onDiscard,
  selection,
}: {
  disabled: boolean;
  dirty: boolean;
  onDiscard: () => void;
  selection: FactorySelectorSelection;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { confirmDiscard, dialog } = useDiscardChangesDialog();

  function guard(navigate: () => void, label?: string) {
    if (!dirty) {
      navigate();
      return;
    }
    confirmDiscard({
      actionLabel: label ? "Discard and switch" : "Discard and leave",
      description: `${label ? `Switching to ${label}` : "Leaving this page"} will discard your unsaved edits${label ? " here" : ""}. Saved drafts aren’t affected.`,
      onDiscard: () => {
        onDiscard();
        navigate();
      },
      restoreFocusRef: trigger,
      title: label ? "Switch factories without saving?" : "Leave without saving?",
    });
  }

  return (
    <>
      <div className="min-w-0 empty:hidden">
        <FactorySelector
          {...selection}
          disabled={disabled}
          triggerRef={trigger}
          onManage={guard}
          onSwitch={guard}
        />
      </div>
      {dialog}
    </>
  );
}
