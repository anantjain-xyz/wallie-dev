import { notFound } from "next/navigation";
import { z } from "zod";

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

const factoryIdSchema = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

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
  searchParams: Promise<{ factory?: string | string[] }>;
}) {
  const { workspaceSlug } = await params;
  const [{ currentMember, supabase, workspace }, factories, query] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
    searchParams,
  ]);
  if (!isWorkspaceOperator(currentMember)) notFound();
  const activeFactories = factories.filter(({ status }) => status === "active");
  const factoryId = factoryIdSchema.safeParse(query.factory);
  const { data: factory, error } = factoryId.success
    ? await selectFactory(supabase, workspace.id, factoryId.data)
    : { data: null, error: null };
  if (error) throw error;
  if (!factory)
    return (
      <FactoryUnavailable
        actions={<FactorySelector factories={activeFactories} selectedValue="unavailable" />}
        title="Policies"
        workspaceSlug={workspaceSlug}
      />
    );

  return (
    <FactoryPoliciesView
      factoryId={factory.id}
      factoryName={factory.name}
      factorySelection={{ factories: activeFactories, selectedValue: factory.id }}
      isDefaultFactory={factory.is_default}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    />
  );
}
