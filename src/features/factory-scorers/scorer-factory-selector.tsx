"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useContext, useRef, useTransition } from "react";
import { createPortal } from "react-dom";

import { workspaceFactorySwitchHref } from "@/components/app-shell/workspace-location";
import { WorkspaceScopeContext } from "@/components/app-shell/workspace-scope-context";
import { ChevronsUpDownIcon } from "@/components/shared/icons/chevrons-up-down-icon";
import { FactoryIcon } from "@/components/shared/icons/factory-icon";
import { FilterSelectTrigger } from "@/components/ui/filter-controls";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { ControlTooltip } from "@/components/ui/tooltip";
import {
  activeFactoryOptions,
  factorySwitchHref,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import {
  HeaderFactoryMenu,
  SCOPE_MENU_LABEL_CLASS,
  WORKSPACE_FACTORY_TRIGGER_CLASS,
} from "@/features/factories/header-factory-menu";
import { cn } from "@/lib/utils";

import { useScorerDraftGuard } from "./scorer-draft-guard";
import { scorerFactoryLabel } from "./scorer-factory-label";

export function ScorerFactorySelector({
  factories,
  selectedValue,
}: {
  factories: readonly FactorySelectionOption[];
  selectedValue: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const search = useSearchParams();
  const trigger = useRef<HTMLButtonElement>(null);
  const [pending, startTransition] = useTransition();
  const draft = useScorerDraftGuard();
  const guarded = useContext(WorkspaceScopeContext)?.guardedPicker;
  if (guarded && !guarded.target) return null;

  function guardFromPicker(navigate: () => void) {
    if (draft) draft.guard(navigate, trigger.current ?? undefined);
    else navigate();
  }

  function selectValue(value: string) {
    if (value === selectedValue || value === "unavailable") return;
    const switchHref = guarded ? workspaceFactorySwitchHref : factorySwitchHref;
    const href = switchHref(pathname, search.toString(), value, ["revision", "preset", "q"]);
    guardFromPicker(() => startTransition(() => router.push(href, { scroll: false })));
  }

  const active = activeFactoryOptions(factories);
  const choices = active.map((factory) => ({
    value: factory.id,
    label: `${scorerFactoryLabel(factory, active)}${factory.isDefault ? " · Default" : ""}`,
  }));
  const currentLabel =
    choices.find(({ value }) => value === selectedValue)?.label ?? "Factory unavailable";
  const selector = guarded?.manageFactoriesHref ? (
    <HeaderFactoryMenu
      choices={choices}
      label={currentLabel}
      manageDisabled={draft?.busy}
      manageHref={guarded.manageFactoriesHref}
      onManage={guardFromPicker}
      onValueChange={selectValue}
      pending={pending}
      triggerRef={trigger}
      value={selectedValue}
    />
  ) : (
    <Select value={selectedValue} onValueChange={selectValue}>
      {guarded ? (
        <ControlTooltip className="max-w-full" content={`Factory: ${currentLabel}`}>
          <SelectTrigger
            accessibleLabel="Factory"
            aria-busy={pending}
            className={WORKSPACE_FACTORY_TRIGGER_CLASS}
            id="workspace-factory-trigger"
            indicator={<ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted" />}
            ref={trigger}
          >
            <FactoryIcon className="hidden size-3.5 shrink-0 text-muted sm:inline-block" />
            <span className="min-w-0 truncate">{currentLabel}</span>
          </SelectTrigger>
        </ControlTooltip>
      ) : (
        <FilterSelectTrigger
          accessibleLabel="Factory"
          aria-busy={pending}
          className="max-w-full sm:max-w-64"
          ref={trigger}
        />
      )}
      <SelectContent
        align={guarded ? "start" : "end"}
        className={cn(
          "w-max min-w-[max(12rem,var(--radix-select-trigger-width))] max-w-[min(24rem,var(--radix-select-content-available-width,100vw),calc(100vw-(var(--overlay-gutter-inline)*2)))]",
          guarded && "ui-scope-menu min-w-[max(15rem,var(--radix-select-trigger-width))]",
        )}
      >
        {selectedValue === "unavailable" ? (
          <SelectItem
            disabled
            indicatorPosition={guarded ? "end" : "start"}
            value="unavailable"
            wrap
          >
            Factory unavailable
          </SelectItem>
        ) : null}
        {guarded && choices.length > 0 ? (
          <div className={SCOPE_MENU_LABEL_CLASS}>Factories</div>
        ) : null}
        {choices.map(({ label, value }) => (
          <SelectItem
            indicatorPosition={guarded ? "end" : "start"}
            key={value}
            leading={
              guarded ? (
                <FactoryIcon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    selectedValue === value ? "text-accent" : "text-muted",
                  )}
                />
              ) : undefined
            }
            value={value}
            wrap
          >
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  return guarded?.target ? createPortal(selector, guarded.target) : selector;
}
