import { notFound } from "next/navigation";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import { FactoryPoliciesView } from "@/features/factory-policies/factory-policies-view";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { selectFactory } from "@/lib/factory-definitions/storage";

export default scopeFactoryIndex(PoliciesPage, {
  picker: "guarded",
  route: "policies",
  title: "Policies",
});

/**
 * Factory → Policies. Workspace owners and admins only, like Runtime &
 * Releases: these forms save the factory definition draft, which only they may
 * write.
 */
async function PoliciesPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  /** `scopeFactoryIndex` resolves the factory and passes its id. */
  searchParams: Promise<{ factory: string }>;
}) {
  const { workspaceSlug } = await params;
  const [{ currentMember, supabase, workspace }, factories, query] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
    searchParams,
  ]);
  if (!isWorkspaceOperator(currentMember)) notFound();
  const { data: factory, error } = await selectFactory(supabase, workspace.id, query.factory);
  if (error) throw error;
  if (!factory)
    return (
      <FactoryUnavailable
        actions={<FactorySelector factories={factories} selectedValue="unavailable" />}
        title="Policies"
        workspaceSlug={workspaceSlug}
      />
    );

  return (
    <FactoryPoliciesView
      factoryId={factory.id}
      factoryName={factory.name}
      factorySelection={{ factories, selectedValue: factory.id }}
      isDefaultFactory={factory.is_default}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    />
  );
}
