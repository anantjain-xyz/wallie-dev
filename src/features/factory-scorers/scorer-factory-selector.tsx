"use client";

import { useRef } from "react";

import {
  activeFactoryOptions,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";

import { useScorerDraftGuard } from "./scorer-draft-guard";
import { scorerFactoryLabel } from "./scorer-factory-label";

export function ScorerFactorySelector({
  factories,
  selectedValue,
}: {
  factories: readonly FactorySelectionOption[];
  selectedValue: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const draft = useScorerDraftGuard();
  const active = activeFactoryOptions(factories);

  function guardFromPicker(navigate: () => void) {
    if (draft) draft.guard(navigate, trigger.current);
    else navigate();
  }

  return (
    <FactorySelector
      factories={active.map((factory) => ({
        ...factory,
        name: `${scorerFactoryLabel(factory, active)}${factory.isDefault ? " · Default" : ""}`,
      }))}
      manageDisabled={draft?.busy}
      onManage={guardFromPicker}
      onSwitch={guardFromPicker}
      resetParams={["revision", "preset", "q"]}
      selectedValue={selectedValue}
      triggerRef={trigger}
    />
  );
}
