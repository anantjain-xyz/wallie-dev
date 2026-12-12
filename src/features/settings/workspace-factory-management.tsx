import "server-only";

import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { WorkspaceFactoryManagementIsland } from "@/features/settings/islands/factory-management-island";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import type { Tables } from "@/lib/supabase/database.types";

export type FactoryManagementMember = {
  id: string;
  label: string;
  factoryRole: "manager" | "member" | null;
  workspaceRole: Tables<"workspace_members">["role"];
};

const memberPageSize = 500;

async function readMemberPages<Row>(
  readPage: (after?: string) => PromiseLike<{ data: Row[] | null; error: unknown }>,
  cursor: (row: Row) => string,
) {
  const rows: Row[] = [];
  let after: string | undefined;
  for (;;) {
    const { data, error } = await readPage(after);
    if (error || !data) throw error ?? new Error("Factory membership page unavailable.");
    rows.push(...data);
    if (data.length < memberPageSize) return rows;
    after = cursor(data[data.length - 1]);
  }
}

type FactoryRosterClient = Awaited<
  ReturnType<typeof loadAuthenticatedWorkspaceContext>
>["supabase"];

/**
 * Every active human workspace member with their role in this factory, read through RLS, or null
 * when any page fails, so no caller renders an incomplete roster.
 */
export async function loadFactoryManagementMembers(
  supabase: FactoryRosterClient,
  workspaceId: string,
  factoryId: string,
): Promise<FactoryManagementMember[] | null> {
  const membership = await Promise.all([
    readMemberPages(
      (after) => {
        const query = supabase
          .from("factory_members")
          .select("member_id, role")
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factoryId)
          .is("revoked_at", null)
          .order("member_id")
          .limit(memberPageSize);
        return after ? query.gt("member_id", after) : query;
      },
      (row) => row.member_id,
    ),
    readMemberPages(
      (after) => {
        const query = supabase
          .from("workspace_members")
          .select("id, full_name, email, role")
          .eq("workspace_id", workspaceId)
          .eq("kind", "human")
          .eq("is_active", true)
          .order("id")
          .limit(memberPageSize);
        return after ? query.gt("id", after) : query;
      },
      (row) => row.id,
    ),
  ]).catch(() => null);
  if (!membership) return null;

  const [grants, workspaceMembers] = membership;
  const roles = new Map(
    grants.map(
      ({ member_id, role }) => [member_id, role === "manager" ? "manager" : "member"] as const,
    ),
  );
  return workspaceMembers
    .map(({ email, full_name, id, role }) => ({
      factoryRole: roles.get(id) ?? null,
      id,
      label: [full_name?.trim(), email].filter(Boolean).join(" · ") || "Workspace member",
      workspaceRole: role,
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

/** The archived-factory panel in Settings → Workspace → Factories. */
export async function WorkspaceFactoryManagement({
  factoryId,
  workspaceSlug,
}: {
  factoryId: string;
  workspaceSlug: string;
}) {
  const [{ supabase, workspace }, options] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const factory = options.find(({ canManage, id }) => canManage && id === factoryId);
  if (!factory) {
    return (
      <p className="type-secondary text-muted" role="status">
        Factory management unavailable. This factory may be unavailable, or you may not have access
        to manage it.
      </p>
    );
  }

  const members = await loadFactoryManagementMembers(supabase, workspace.id, factory.id);
  if (!members) {
    return <WorkspaceSettingsLoadError label="factory management" />;
  }
  return (
    <WorkspaceFactoryManagementIsland
      key={factory.id}
      factory={factory}
      members={members}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    />
  );
}
