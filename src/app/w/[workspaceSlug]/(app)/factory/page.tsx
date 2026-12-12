import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { loadFactoryOverviewData } from "@/features/factories/factory-overview-data";
import { FactoryOverviewView } from "@/features/factories/factory-overview-view";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";

import FactoryOverviewLoading from "./loading";

export default scopeFactoryIndex(FactoryOverviewPage, {
  loading: FactoryOverviewLoading,
  route: "factory",
  title: "Overview",
});

async function FactoryOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<{ factory?: string | string[] }>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const [{ currentMember, supabase, workspace }, factories] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const requestedId = typeof query.factory === "string" ? query.factory.toLowerCase() : null;
  const factory = factories.find(({ id, status }) => status === "active" && id === requestedId);
  if (!factory) {
    return (
      <FactoryUnavailable
        actions={<FactorySelector factories={factories} selectedValue="unavailable" />}
        title="Overview"
        workspaceSlug={workspaceSlug}
      />
    );
  }

  const canManageDefinition = isWorkspaceOperator(currentMember);
  const data = await loadFactoryOverviewData(supabase, {
    workspaceId: workspace.id,
    factory,
    canManageDefinition,
  });

  return (
    <FactoryOverviewView
      canManageDefinition={canManageDefinition}
      data={data}
      factories={factories}
      factory={factory}
      factorySelector={<FactorySelector factories={factories} selectedValue={factory.id} />}
      workspaceId={workspace.id}
      workspaceSlug={workspaceSlug}
    />
  );
}
