import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import {
  activeFactoryOptions,
  resolveFactorySelection,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import { RunHistoryIsland } from "@/features/settings/islands/advanced-islands";

/** Retention and exports for workspace managers; `?factory=` picks whose retention limits to edit. */
export async function RunHistorySection({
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
    <RunHistoryPanel
      options={options}
      requestedFactory={requestedFactory}
      workspaceId={workspaceId}
    />
  );
}

export function RunHistoryPanel({
  options,
  requestedFactory,
  workspaceId,
}: {
  options: FactorySelectionOption[] | null;
  requestedFactory?: string | string[];
  workspaceId: string;
}) {
  const factories = options === null ? null : activeFactoryOptions(options);
  // No `?factory=` selects the default factory; an unknown or archived one selects none.
  const selection = factories
    ? resolveFactorySelection(factories, requestedFactory, { useFirstVisible: true })
    : null;
  return (
    <RunHistoryIsland
      factories={factories}
      selectedFactoryId={selection?.kind === "factory" ? selection.factory.id : null}
      workspaceId={workspaceId}
    />
  );
}
