"use client";

import type { WorkspaceScope } from "@/components/app-shell/workspace-location";
import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import { FactoryIcon } from "@/components/shared/icons/factory-icon";
import { LayersIcon } from "@/components/shared/icons/layers-icon";
import { LockIcon } from "@/components/shared/icons/lock-icon";
import { Tooltip } from "@/components/ui/tooltip";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FactorySelector, factoryOptionLabel } from "@/features/factories/factory-selector";

export function workspaceFactoryScopeLabel(
  scope: WorkspaceScope,
  activeCount: number,
  choices: readonly FactorySelectionOption[],
) {
  switch (scope.kind) {
    case "factory":
      return factoryOptionLabel(scope.factory, choices);
    case "all":
      return activeCount ? "All factories" : "No factory access";
    case "pick":
      return choices.length ? "Choose a factory" : "Factory unavailable";
    case "unavailable":
      return "Factory unavailable";
    default:
      return null;
  }
}

export function WorkspaceFactoryPicker({
  allowAll,
  choices,
  guardTarget,
  manageFactoriesHref,
  picker,
  resetParams,
  scope,
  visibleFactoryCount,
}: {
  allowAll: boolean;
  choices: readonly FactorySelectionOption[];
  guardTarget?: (target: HTMLDivElement | null) => void;
  manageFactoriesHref?: string;
  picker: WorkspaceScopeSnapshot["picker"];
  resetParams?: readonly string[];
  scope: WorkspaceScope;
  visibleFactoryCount: number;
}) {
  if (scope.kind === "global" || scope.kind === "resource-pending") return null;
  if (picker === "recovery" && scope.kind === "pick") return null;
  const canPick = picker === "header" || picker === "guarded";
  const onlyChoice =
    visibleFactoryCount <= 1 &&
    ((scope.kind === "factory" && scope.factory.status === "active") ||
      (scope.kind === "all" && visibleFactoryCount === 1)) &&
    !manageFactoriesHref;
  const label = workspaceFactoryScopeLabel(scope, visibleFactoryCount, choices);
  const readOnlyIcon =
    picker === "locked" ? (
      <LockIcon className="hidden size-3.5 shrink-0 text-muted sm:inline-block" />
    ) : scope.kind === "all" && visibleFactoryCount > 0 ? (
      <LayersIcon className="hidden size-3.5 shrink-0 text-accent sm:inline-block" />
    ) : (
      <FactoryIcon className="hidden size-3.5 shrink-0 text-muted sm:inline-block" />
    );

  const content =
    !canPick || !choices.length || onlyChoice ? (
      <Tooltip content={`Factory: ${label}`}>
        <span className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-content px-1.5 py-1 text-[13px] font-medium text-muted sm:px-2 md:h-8 md:min-h-8">
          {readOnlyIcon}
          <span className="sr-only">Factory: </span>
          <span className="min-w-0 truncate">{label}</span>
        </span>
      </Tooltip>
    ) : guardTarget ? (
      <div className="min-w-0" ref={guardTarget} />
    ) : (
      <FactorySelector
        allowAll={allowAll}
        factories={choices}
        manageFactoriesHref={manageFactoriesHref}
        onSwitch={(navigate) => runWorkspaceGuardedNavigation(navigate)}
        presentation="header"
        resetParams={resetParams}
        selectedValue={scope.kind === "factory" ? scope.factory.id : scope.kind}
      />
    );
  return (
    // On the one-row phone header the factory label gives up width before the workspace name.
    <div
      className="flex min-w-0 items-center gap-0.5 max-sm:shrink-[2] sm:max-w-60"
      data-shell-factory=""
    >
      <span aria-hidden="true" className="select-none px-0.5 text-sm font-light text-border-strong">
        /
      </span>
      {content}
    </div>
  );
}
