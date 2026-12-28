import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";

type SupabaseLike = Pick<SupabaseClient<Database>, "from">;

export type EffectiveSessionRepository = {
  defaultBranch: string | null;
  fullName: string;
  githubInstallationId: string;
  htmlUrl: string;
  id: string;
  isArchived: boolean;
};

export type EffectiveSessionRepositoryResolution = {
  repository: EffectiveSessionRepository | null;
  repositoryId: string | null;
};

const repositorySelect =
  "id, github_installation_id, full_name, html_url, default_branch, is_archived";

function mapRepository(
  row: Pick<
    Tables<"github_repositories">,
    "default_branch" | "full_name" | "github_installation_id" | "html_url" | "id" | "is_archived"
  >,
): EffectiveSessionRepository {
  return {
    defaultBranch: row.default_branch,
    fullName: row.full_name,
    githubInstallationId: row.github_installation_id,
    htmlUrl: row.html_url,
    id: row.id,
    isArchived: row.is_archived,
  };
}

async function loadRepository(
  supabase: SupabaseLike,
  input: {
    factoryId: string;
    repositoryId: string;
    workspaceId: string;
  },
  requireConnected = false,
) {
  const repositories = supabase.from("github_repositories");
  let query = (
    requireConnected
      ? repositories.select(`${repositorySelect}, github_installations!inner(id)`)
      : repositories.select(repositorySelect)
  )
    .eq("id", input.repositoryId)
    .eq("workspace_id", input.workspaceId)
    .eq("factory_id", input.factoryId);
  if (requireConnected) {
    query = query
      .eq("github_installations.workspace_id", input.workspaceId)
      .eq("github_installations.suspended", false);
  }
  const { data, error } = await query.maybeSingle();

  if (error) {
    throw error;
  }

  return data ? mapRepository(data) : null;
}

export async function resolveEffectiveSessionRepository(input: {
  factoryId: string;
  pinnedRepositoryId?: string;
  sessionId: string;
  supabase: SupabaseLike;
  workspaceId: string;
}): Promise<EffectiveSessionRepositoryResolution> {
  // A queued generation has already selected its repository. A changed default
  // or missing connection cannot redirect that work to another checkout.
  if (input.pinnedRepositoryId) {
    const repository = await loadRepository(
      input.supabase,
      {
        factoryId: input.factoryId,
        repositoryId: input.pinnedRepositoryId,
        workspaceId: input.workspaceId,
      },
      true,
    );
    return { repository, repositoryId: input.pinnedRepositoryId };
  }
  // Only the repository the session records. A session without one never takes
  // one that its workspace links or selects later.
  const { data: session, error } = await input.supabase
    .from("sessions")
    .select("github_repository_id")
    .eq("workspace_id", input.workspaceId)
    .eq("id", input.sessionId)
    .maybeSingle();
  if (error) throw error;

  const repository = session?.github_repository_id
    ? await loadRepository(input.supabase, {
        factoryId: input.factoryId,
        repositoryId: session.github_repository_id,
        workspaceId: input.workspaceId,
      })
    : null;
  return { repository, repositoryId: repository?.id ?? null };
}
