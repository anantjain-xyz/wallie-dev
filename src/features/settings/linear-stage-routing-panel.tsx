import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import {
  activeFactoryOptions,
  resolveFactorySelection,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryLinearStageRouting } from "@/features/settings/factory-linear-stage-routing";

/**
 * Per-factory Linear stage routing with an explicit factory picker (`?factory=`).
 * Free of Settings-page state so it can move under Factory later.
 */
export async function LinearStageRoutingSection({
  requestedFactory,
  workspaceId,
  workspaceSlug,
}: {
  requestedFactory?: string | string[];
  workspaceId: string;
  workspaceSlug: string;
}) {
  const options = await loadWorkspaceFactoryOptions(workspaceSlug).catch(() => null);
  return (
    <LinearStageRoutingPanel
      options={options}
      requestedFactory={requestedFactory}
      workspaceId={workspaceId}
    />
  );
}

export function LinearStageRoutingPanel({
  options,
  requestedFactory,
  workspaceId,
}: {
  options: FactorySelectionOption[] | null;
  requestedFactory?: string | string[];
  workspaceId: string;
}) {
  if (options === null) {
    return (
      <p className="text-sm text-danger" role="alert">
        Couldn’t load factories. Refresh the page to try again.
      </p>
    );
  }
  const factories = activeFactoryOptions(options);
  const selection = resolveFactorySelection(factories, requestedFactory, { useFirstVisible: true });
  const factory = selection.kind === "factory" ? selection.factory : null;
  return (
    <div className="space-y-4">
      {factories.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-foreground">Factory</span>
          <FactorySelector factories={factories} selectedValue={factory?.id ?? "unavailable"} />
        </div>
      ) : null}
      {factory ? (
        <FactoryLinearStageRouting
          factoryId={factory.id}
          factoryName={factory.name}
          key={factory.id}
          workspaceId={workspaceId}
        />
      ) : (
        <p className="text-xs text-muted" role="status">
          {requestedFactory !== undefined
            ? "Choose an active factory to view its stage routing."
            : "No factories available. Ask a workspace owner or admin for access."}
        </p>
      )}
    </div>
  );
}
