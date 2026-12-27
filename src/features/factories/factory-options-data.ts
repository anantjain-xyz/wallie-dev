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
import { createSupabaseServerClient } from "@/lib/supabase/server";

const PAGE_SIZE = 250;

/**
 * Every factory in the workspace the signed-in user can see, with its active
 * managers. Row-level security limits the rows, so the slug alone is enough to
 * ask before the workspace check has answered.
 *
 * The read starts at `workspaces` on purpose: filtering `factories` through an
 * embedded workspace makes Postgres run the row-level security check on every
 * factory in the database.
 */
async function readWorkspaceFactories(workspaceSlug: string) {
  const supabase = await createSupabaseServerClient();
  const inFactories = { referencedTable: "factories" };
  const query = supabase
    .from("workspaces")
    .select(
      "factories!factories_workspace_id_fkey(id, name, slug, is_default, status, factory_members!factory_members_workspace_factory_fkey(member_id))",
    )
    .eq("slug", workspaceSlug)
    .eq("factories.factory_members.role", "manager")
    .is("factories.factory_members.revoked_at", null)
    .order("is_default", { ascending: false, ...inFactories })
    .order("name", inFactories)
    .order("id", inFactories);
  const factories: NonNullable<Awaited<typeof query>["data"]>[number]["factories"] = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    const { data, error } = await query.range(start, start + PAGE_SIZE - 1, inFactories);
    if (error) throw error;
    const page = data[0]?.factories ?? [];
    factories.push(...page);
    if (page.length < PAGE_SIZE) return factories;
  }
}

export const loadWorkspaceFactoryOptions = cache(
  async (workspaceSlug: string): Promise<FactorySelectionOption[]> => {
    const pendingFactories = readWorkspaceFactories(workspaceSlug);
    // The workspace check decides first: its login redirect or not-found must
    // win over a factories read that failed for the same reason.
    pendingFactories.catch(() => undefined);
    const { currentMember } = await loadAuthenticatedWorkspaceContext(workspaceSlug);
    const factories = await pendingFactories;

    const workspaceOperator = isWorkspaceOperator(currentMember);
    const activeHuman = currentMember.kind === "human" && currentMember.is_active;
    const options: FactorySelectionOption[] = [];
    for (const factory of factories) {
      if (factory.status !== "active" && factory.status !== "archived") continue;
      options.push({
        canManage:
          workspaceOperator ||
          (activeHuman &&
            factory.factory_members.some(({ member_id }) => member_id === currentMember.id)),
        id: factory.id,
        name: factory.name,
        slug: factory.slug,
        isDefault: factory.is_default,
        status: factory.status,
      });
    }
    return options;
  },
);

export const loadActiveWorkspaceFactoryOptions = cache(async (workspaceSlug: string) =>
  activeFactoryOptions(await loadWorkspaceFactoryOptions(workspaceSlug)),
);
