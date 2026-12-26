import type { User } from "@supabase/supabase-js";

import { resolveAppOrigin } from "@/lib/app-url";
import {
  onboardingWorkspacePath,
  personalCodexConnectReturnPath,
  workspaceBasePath,
  workspaceBotPath,
} from "@/lib/routes";
import type { Database } from "@/lib/supabase/database.types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type WorkspaceSummary = Pick<
  Database["public"]["Tables"]["workspaces"]["Row"],
  "id" | "name" | "slug"
>;

type UserMetadata = {
  avatar_url?: string;
  full_name?: string;
  name?: string;
  picture?: string;
};

export function normalizeNextPath(value: string | null | undefined, fallback = "/") {
  if (!value) {
    return fallback;
  }

  try {
    const redirectOrigin = resolveAppOrigin();
    const parsed = new URL(value, redirectOrigin);

    if (parsed.origin !== redirectOrigin) {
      return fallback;
    }

    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return fallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function workspaceLoginRedirectPath(workspaceSlug: string) {
  return normalizeNextPath(workspaceBasePath(workspaceSlug));
}

export function isWorkspaceInvitationPath(path: string) {
  return path.startsWith("/invite/");
}

export async function ensureProfileForUser(supabase: SupabaseServerClient, user: User) {
  const metadata = (user.user_metadata ?? {}) as UserMetadata;
  const fullName = metadata.full_name ?? metadata.name ?? null;
  const avatarUrl = metadata.avatar_url ?? metadata.picture ?? null;

  const { error } = await supabase.rpc("ensure_own_profile", {
    actor_avatar_url: avatarUrl ?? undefined,
    actor_email: user.email ?? undefined,
    actor_full_name: fullName ?? undefined,
  });

  if (error) {
    throw error;
  }
}

export async function loadOwnProfileDisplay(supabase: SupabaseServerClient, userId: string) {
  const { data, error } = await supabase
    .from("profiles")
    .select("avatar_url")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return {
    avatarUrl: data?.avatar_url ?? null,
    found: data !== null,
  };
}

export async function getDefaultWorkspace(supabase: SupabaseServerClient) {
  const { data, error } = await supabase
    .from("workspaces")
    .select("id, name, slug, deletion_requested_at")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data satisfies WorkspaceSummary | null;
}

export async function getWorkspaceBySlugForUser(
  supabase: SupabaseServerClient,
  workspaceSlug: string,
  userId: string,
) {
  const { data, error } = await supabase
    .from("workspaces")
    .select(
      "id, name, slug, avatar_path, deletion_requested_at, current_member:workspace_members!inner(id, role, is_active, kind)",
    )
    .eq("slug", workspaceSlug)
    .eq("current_member.user_id", userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!data) return null;

  const [currentMember] = data.current_member;
  if (!currentMember) return null;

  return {
    currentMember,
    workspace: {
      avatar_path: data.avatar_path,
      deletion_requested_at: data.deletion_requested_at,
      id: data.id,
      name: data.name,
      slug: data.slug,
    },
  } satisfies {
    currentMember: Pick<
      Database["public"]["Tables"]["workspace_members"]["Row"],
      "id" | "is_active" | "kind" | "role"
    >;
    workspace: WorkspaceSummary & {
      avatar_path: string | null;
      deletion_requested_at: string | null;
    };
  };
}

/**
 * Where a signed-in member lands when they open the app: Wallie, their default
 * bot, in their most recently updated workspace. `getDefaultWorkspace` only
 * sees workspaces where they are an active human member, which is exactly who
 * can open Wallie. A workspace being deleted refuses new rows, so opening Wallie
 * there could fail to provision the bot; those land on the board instead.
 */
export async function resolveAuthenticatedHomePath(supabase: SupabaseServerClient) {
  const workspace = await getDefaultWorkspace(supabase);

  if (!workspace) return onboardingWorkspacePath();
  return workspace.deletion_requested_at
    ? workspaceBasePath(workspace.slug)
    : workspaceBotPath(workspace.slug);
}

export async function resolveAuthenticatedSettingsPath(supabase: SupabaseServerClient) {
  const workspace = await getDefaultWorkspace(supabase);

  return workspace ? personalCodexConnectReturnPath(workspace.slug) : onboardingWorkspacePath();
}
