import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  CONNECTORS_FACTORY_RESET_PARAMS,
  FactoryConnectorsView,
} from "@/features/factory-connectors/connectors-page-view";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";

export default scopeFactoryIndex(ConnectorsPage, {
  // The page's own switch guards unsaved stage routing edits.
  picker: "guarded",
  resetParams: CONNECTORS_FACTORY_RESET_PARAMS,
  route: "connectors",
  title: "Connectors",
});

async function ConnectorsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<{
    factory?: string | string[];
    connector?: string | string[];
    slackResult?: string | string[];
  }>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const [{ workspace }, factories] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const requestedId = typeof query.factory === "string" ? query.factory.toLowerCase() : null;
  const factory = factories.find(({ id }) => id === requestedId);
  if (!factory) {
    return (
      <FactoryUnavailable
        actions={
          <FactorySelector
            factories={factories}
            resetParams={CONNECTORS_FACTORY_RESET_PARAMS}
            selectedValue="unavailable"
          />
        }
        title="Connectors"
        workspaceSlug={workspaceSlug}
      />
    );
  }

  return (
    <FactoryConnectorsView
      factory={factory}
      factorySelection={{
        factories,
        resetParams: CONNECTORS_FACTORY_RESET_PARAMS,
        selectedValue: factory.id,
      }}
      workspaceId={workspace.id}
      workspaceSlug={workspaceSlug}
    />
  );
}
