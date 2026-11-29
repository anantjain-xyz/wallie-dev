"use client";

import type { WorkspaceScope } from "@/components/app-shell/workspace-location";
import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FactorySelector, factoryOptionLabel } from "@/features/factories/factory-selector";

export function workspaceFactoryScopeLabel(
  scope: WorkspaceScope,
  activeCount: number,
  canChoose: boolean,
) {
  switch (scope.kind) {
    case "factory":
      return factoryOptionLabel(scope.factory);
    case "all":
      return activeCount ? "All factories" : "No factory access";
    case "pick":
      return canChoose ? "Choose a factory" : "Factory unavailable";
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
  const label = workspaceFactoryScopeLabel(scope, visibleFactoryCount, choices.length > 0);

  const content =
    !canPick || !choices.length || onlyChoice ? (
      <span className="block px-2 py-1" title={label ?? undefined}>
        <span aria-hidden="true" className="ui-shell-scope-caption" data-caption="Factory" />
        <span className="sr-only">Factory: </span>
        <span className="ui-shell-scope-value">{label}</span>
      </span>
    ) : guardTarget ? (
      <div className="min-w-0" ref={guardTarget} />
    ) : (
      <FactorySelector
        allowAll={allowAll}
        factories={choices}
        manageFactoriesHref={manageFactoriesHref}
        presentation="header"
        resetParams={resetParams}
        selectedValue={scope.kind === "factory" ? scope.factory.id : scope.kind}
      />
    );
  return (
    <div
      className="min-w-0 flex-1 border-s border-border ps-1 sm:max-w-48 sm:flex-initial"
      data-shell-factory=""
    >
      {content}
    </div>
  );
}
