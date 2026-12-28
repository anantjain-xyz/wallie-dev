import "server-only";

import { getSupabaseAuthIdentityOrNull, type SupabaseAuthIdentity } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/database.types";

const workspaceSelect =
  "id, name, slug, avatar_path, created_at, updated_at, deletion_requested_at";
const memberSelect = "id, role, is_active, kind";

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type WorkspaceAccessContext = {
  currentMember: Pick<Tables<"workspace_members">, "id" | "is_active" | "kind" | "role">;
  supabase: SupabaseServerClient;
  user: SupabaseAuthIdentity;
  workspace: Pick<Tables<"workspaces">, "avatar_path" | "id" | "name" | "slug">;
};

type WorkspaceAccessFailure = {
  error: string;
  status: 400 | 401 | 403 | 404 | 409;
};

type WorkspaceAccessSuccess = {
  context: WorkspaceAccessContext;
  ok: true;
};

type WorkspaceAccessResult =
  | WorkspaceAccessSuccess
  | (WorkspaceAccessFailure & {
      ok: false;
    });

export async function requireWorkspaceAccessById(
  workspaceId: string | null | undefined,
  options?: {
    allowDeleting?: boolean;
    includeSessionId?: boolean;
    requireManager?: boolean;
    requireOwner?: boolean;
  },
): Promise<WorkspaceAccessResult> {
  if (!workspaceId) {
    return {
      error: "Workspace id is required.",
      ok: false,
      status: 400,
    };
  }

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseAuthIdentityOrNull(supabase, {
    includeSessionId: options?.includeSessionId,
  });

  if (!user) {
    return {
      error: "Sign in before managing workspace settings.",
      ok: false,
      status: 401,
    };
  }

  const [{ data: workspace, error: workspaceError }, { data: currentMember, error: memberError }] =
    await Promise.all([
      supabase.from("workspaces").select(workspaceSelect).eq("id", workspaceId).maybeSingle(),
      supabase
        .from("workspace_members")
        .select(memberSelect)
        .eq("workspace_id", workspaceId)
        .eq("user_id", user.id)
        .maybeSingle(),
    ]);

  // Postgres refuses an id that is not a UUID.
  if (workspaceError?.code === "22P02") {
    return { error: "Workspace not found.", ok: false, status: 404 };
  }

  if (workspaceError) {
    throw workspaceError;
  }

  if (memberError) {
    throw memberError;
  }

  if (!workspace || !currentMember || !currentMember.is_active) {
    return {
      error: "Workspace not found.",
      ok: false,
      status: 404,
    };
  }

  if (currentMember.kind !== "human") {
    return {
      error: "Only human workspace members can use this route.",
      ok: false,
      status: 403,
    };
  }

  if (workspace.deletion_requested_at && !options?.allowDeleting) {
    return { error: "Workspace deletion is in progress.", ok: false, status: 409 };
  }

  if (options?.requireManager && currentMember.role !== "owner" && currentMember.role !== "admin") {
    return {
      error: "Workspace admin access is required for this action.",
      ok: false,
      status: 403,
    };
  }

  if (options?.requireOwner && currentMember.role !== "owner") {
    return {
      error: "Only the workspace owner can perform this action.",
      ok: false,
      status: 403,
    };
  }

  return {
    context: {
      currentMember,
      supabase,
      user,
      workspace,
    },
    ok: true,
  };
}
