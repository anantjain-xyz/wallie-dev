import "server-only";

import { cache } from "react";

import {
  activeFactoryOptions,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";

export const loadWorkspaceFactoryOptions = cache(
  async (workspaceSlug: string): Promise<FactorySelectionOption[]> => {
    const { currentMember, supabase, workspace } =
      await loadAuthenticatedWorkspaceContext(workspaceSlug);
    const query = supabase
      .from("factories")
      .select(
        "id, name, slug, is_default, status, factory_members!factory_members_workspace_factory_fkey(role)",
      )
      .eq("workspace_id", workspace.id)
      .eq("factory_members.member_id", currentMember.id)
      .eq("factory_members.role", "manager")
      .is("factory_members.revoked_at", null)
      .order("is_default", { ascending: false })
      .order("name")
      .order("id");
    const workspaceOperator = isWorkspaceOperator(currentMember);
    const activeHuman = currentMember.kind === "human" && currentMember.is_active;
    const options: FactorySelectionOption[] = [];
    const size = 250;
    for (let start = 0; ; start += size) {
      const { data, error } = await query.range(start, start + size - 1);
      if (error) throw error;
      for (const factory of data) {
        if (factory.status !== "active" && factory.status !== "archived") continue;
        options.push({
          canManage: workspaceOperator || (activeHuman && factory.factory_members.length > 0),
          id: factory.id,
          name: factory.name,
          slug: factory.slug,
          isDefault: factory.is_default,
          status: factory.status,
        });
      }
      if (data.length < size) return options;
    }
  },
);

export const loadActiveWorkspaceFactoryOptions = cache(async (workspaceSlug: string) =>
  activeFactoryOptions(await loadWorkspaceFactoryOptions(workspaceSlug)),
);
