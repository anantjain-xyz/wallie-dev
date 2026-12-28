"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useContext, useId, useTransition, type ComponentProps, type RefObject } from "react";
import { createPortal } from "react-dom";

import { workspaceFactorySwitchHref } from "@/components/app-shell/workspace-location";
import { WorkspaceScopeContext } from "@/components/app-shell/workspace-scope-context";
import { ChevronsUpDownIcon } from "@/components/shared/icons/chevrons-up-down-icon";
import { FactoryIcon } from "@/components/shared/icons/factory-icon";
import { LayersIcon } from "@/components/shared/icons/layers-icon";
import { FilterSelectTrigger } from "@/components/ui/filter-controls";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { SELECT_FIT_CONTENT_CLASS } from "@/components/ui/select-popup";
import { ControlTooltip } from "@/components/ui/tooltip";
import {
  activeFactoryOptions,
  factoryNameLabel,
  factorySwitchHref,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import {
  HeaderFactoryMenu,
  SCOPE_MENU_LABEL_CLASS,
  WORKSPACE_FACTORY_TRIGGER_CLASS,
} from "@/features/factories/header-factory-menu";
import { cn } from "@/lib/utils";

export function factoryOptionLabel(
  factory: FactorySelectionOption,
  options: readonly FactorySelectionOption[],
) {
  return `${factoryNameLabel(factory, options)}${factory.status === "archived" ? " (archived)" : ""}`;
}

/** What a page tells its guarded factory picker to offer. */
export type FactorySelectorSelection = Pick<
  ComponentProps<typeof FactorySelector>,
  "factories" | "resetParams" | "selectedValue"
>;

export function FactorySelector({
  allowAll = false,
  disabled,
  factories: options,
  manageDisabled,
  manageFactoriesHref,
  onManage,
  onSwitch,
  presentation,
  resetParams,
  selectedValue,
  triggerRef,
}: {
  allowAll?: boolean;
  disabled?: boolean;
  factories: readonly FactorySelectionOption[];
  manageDisabled?: boolean;
  manageFactoriesHref?: string;
  onManage?: (navigate: () => void) => void;
  onSwitch?: (navigate: () => void, factoryLabel: string) => void;
  presentation?: "header" | "recovery";
  resetParams?: readonly string[];
  selectedValue: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const search = useSearchParams();
  const { startNavigation } = useOptionalRouteProgress();
  const [pending, startTransition] = useTransition();
  const labelId = useId();
  const chrome = useContext(WorkspaceScopeContext);
  const guarded = onSwitch ? chrome?.guardedPicker : null;
  const inHeader = presentation === "header" || Boolean(guarded);
  const recovery = presentation === "recovery";
  const routePicker = inHeader || recovery;
  if (
    (!routePicker && chrome?.ownsPicker && !onSwitch && !disabled) ||
    (guarded && !guarded.target)
  )
    return null;

  const factories = activeFactoryOptions(options);
  const selectedFactory = factories.find(({ id }) => id === selectedValue);
  const effectiveValue =
    selectedFactory || (selectedValue === "all" && allowAll) || selectedValue === "pick"
      ? selectedValue
      : "unavailable";
  const placeholder =
    effectiveValue === "pick"
      ? "Choose a factory"
      : effectiveValue === "unavailable"
        ? "Factory unavailable"
        : null;
  const label = selectedFactory
    ? factoryOptionLabel(selectedFactory, factories)
    : (placeholder ?? "All factories");
  const manageHref =
    presentation === "header"
      ? manageFactoriesHref
      : onManage
        ? guarded?.manageFactoriesHref
        : undefined;
  if (!factories.length && !manageHref) return null;
  const triggerLabel = (
    <span className="min-w-0 truncate" id={labelId}>
      {label}
    </span>
  );
  const allDescription =
    factories.length > 1 ? `Combined view · ${factories.length} factories` : "Combined view";

  function selectValue(value: string) {
    if (value === effectiveValue || value === "unavailable") return;
    const href = routePicker
      ? workspaceFactorySwitchHref(
          pathname,
          search.toString(),
          value,
          resetParams,
          window.location.hash,
        )
      : factorySwitchHref(pathname, search.toString(), value, resetParams);
    const navigate = () => {
      if (presentation) startNavigation(href);
      startTransition(() => router.push(href, { scroll: false }));
    };
    if (onSwitch) {
      const factory = factories.find((option) => option.id === value);
      onSwitch(navigate, factory ? factoryOptionLabel(factory, factories) : "All factories");
    } else navigate();
  }

  const selector = manageHref ? (
    <HeaderFactoryMenu
      choices={[
        ...(allowAll ? [{ value: "all", label: "All factories" }] : []),
        ...factories.map((factory) => ({
          value: factory.id,
          label: factoryOptionLabel(factory, factories),
        })),
      ]}
      disabled={disabled}
      label={label}
      manageDisabled={manageDisabled}
      manageHref={manageHref}
      onManage={onManage}
      onValueChange={selectValue}
      pending={pending}
      triggerRef={triggerRef}
      value={effectiveValue}
    />
  ) : (
    <Select disabled={disabled} onValueChange={selectValue} value={effectiveValue}>
      {routePicker ? (
        <ControlTooltip className="max-w-full" content={`Factory: ${label}`} disabled={!inHeader}>
          <SelectTrigger
            accessibleLabel="Factory"
            aria-busy={pending}
            aria-describedby={labelId}
            className={
              inHeader ? WORKSPACE_FACTORY_TRIGGER_CLASS : "min-h-11 w-auto max-w-full gap-2"
            }
            id={inHeader ? "workspace-factory-trigger" : undefined}
            indicator={
              inHeader ? <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted" /> : undefined
            }
            ref={triggerRef}
          >
            {inHeader ? (
              effectiveValue === "all" ? (
                <LayersIcon className="hidden size-3.5 shrink-0 text-accent sm:inline-block" />
              ) : (
                <FactoryIcon className="hidden size-3.5 shrink-0 text-muted sm:inline-block" />
              )
            ) : null}
            {triggerLabel}
          </SelectTrigger>
        </ControlTooltip>
      ) : (
        <FilterSelectTrigger
          accessibleLabel="Factory"
          aria-busy={pending}
          aria-describedby={labelId}
          className="max-w-full sm:max-w-52"
          data-value={effectiveValue}
          ref={triggerRef}
        >
          {triggerLabel}
        </FilterSelectTrigger>
      )}
      <SelectContent
        align={routePicker ? "start" : "end"}
        className={cn(
          SELECT_FIT_CONTENT_CLASS,
          inHeader && "ui-scope-menu min-w-[max(15rem,var(--radix-select-trigger-width))]",
        )}
      >
        {placeholder ? (
          <SelectItem
            disabled
            indicatorPosition={inHeader ? "end" : "start"}
            value={effectiveValue}
            wrap
          >
            {placeholder}
          </SelectItem>
        ) : null}
        {allowAll ? (
          <>
            {inHeader ? <div className={SCOPE_MENU_LABEL_CLASS}>Factory scope</div> : null}
            <SelectItem
              className={inHeader ? "py-2" : undefined}
              description={inHeader ? allDescription : undefined}
              indicatorPosition={inHeader ? "end" : "start"}
              leading={
                inHeader ? (
                  <LayersIcon
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      effectiveValue === "all" ? "text-accent" : "text-muted",
                    )}
                  />
                ) : undefined
              }
              value="all"
              wrap
            >
              All factories
            </SelectItem>
          </>
        ) : null}
        {allowAll && inHeader && factories.length > 0 ? (
          <div aria-hidden="true" className="my-1 h-px bg-border" />
        ) : null}
        {inHeader && factories.length > 0 ? (
          <div className={SCOPE_MENU_LABEL_CLASS}>Factories</div>
        ) : null}
        {factories.map((factory) => (
          <SelectItem
            indicatorPosition={inHeader ? "end" : "start"}
            key={factory.id}
            leading={
              inHeader ? (
                <FactoryIcon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    effectiveValue === factory.id ? "text-accent" : "text-muted",
                  )}
                />
              ) : undefined
            }
            value={factory.id}
            wrap
          >
            {factoryOptionLabel(factory, factories)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  return guarded?.target ? createPortal(selector, guarded.target) : selector;
}
