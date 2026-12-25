import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

type ApproverPolicy = { anyoneCanApprove: boolean; approverMemberIds: string[] };

/**
 * A published definition never changes, so its approver lists keep members who
 * have since left. Drops those, as `internal.session_execution_stages` does: a
 * list with nobody left means owners and admins approve, and a list with at
 * least one active member stays exclusive to its active members.
 */
export async function withActiveApprovers<Stage extends ApproverPolicy>(
  client: Pick<SupabaseClient<Database>, "from">,
  workspaceId: string,
  stage: Stage,
): Promise<Stage> {
  if (stage.anyoneCanApprove || stage.approverMemberIds.length === 0) return stage;
  const { data, error } = await client
    .from("workspace_members")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("kind", "human")
    .eq("is_active", true)
    .in("id", stage.approverMemberIds);
  // An unreadable member list must not open the stage to owners and admins.
  if (error) throw error;
  const active = new Set(data.map(({ id }) => id));
  return { ...stage, approverMemberIds: stage.approverMemberIds.filter((id) => active.has(id)) };
}
