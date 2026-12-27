import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SessionRepositoryOption } from "@/features/sessions/types";
import type { Database } from "@/lib/supabase/database.types";

type SupabaseLike = Pick<SupabaseClient<Database>, "from">;

const REPOSITORY_PAGE_SIZE = 1000;

export type SessionRepositoryOptionsWithPrimary = {
  primaryGithubRepositoryId: string | null;
  repositoryOptions: SessionRepositoryOption[];
};

export async function loadSessionRepositoryOptionsWithPrimary(input: {
  factoryId: string;
  supabase: SupabaseLike;
  workspaceId: string;
}): Promise<SessionRepositoryOptionsWithPrimary> {
  // A workspace has at most one primary repository, so read it once instead of embedding every
  // repository's profile in the list.
  const [repositoryOptions, primaryProfile] = await Promise.all([
    loadSessionRepositoryOptions(input),
    input.supabase
      .from("workspace_repository_profiles")
      .select("github_repository_id")
      .eq("workspace_id", input.workspaceId)
      .eq("is_primary", true)
      .maybeSingle(),
  ]);

  if (primaryProfile.error) throw primaryProfile.error;

  const primaryId = primaryProfile.data?.github_repository_id;
  const primaryRepository = repositoryOptions.find((repository) => repository.id === primaryId);

  return {
    primaryGithubRepositoryId: primaryRepository?.id ?? null,
    repositoryOptions,
  };
}

async function loadSessionRepositoryOptions(input: {
  factoryId: string;
  supabase: SupabaseLike;
  workspaceId: string;
}): Promise<SessionRepositoryOption[]> {
  const repositories: SessionRepositoryOption[] = [];

  for (let from = 0; ; from += REPOSITORY_PAGE_SIZE) {
    const { data, error } = await input.supabase
      .from("github_repositories")
      .select("id, full_name, github_installations!inner(id)")
      .eq("workspace_id", input.workspaceId)
      .eq("factory_id", input.factoryId)
      .eq("is_archived", false)
      .eq("github_installations.workspace_id", input.workspaceId)
      .eq("github_installations.suspended", false)
      .order("full_name", { ascending: true })
      .range(from, from + REPOSITORY_PAGE_SIZE - 1);

    if (error) throw error;

    const rows = data ?? [];
    for (const row of rows) {
      repositories.push({
        fullName: row.full_name,
        id: row.id,
      });
    }

    if (rows.length < REPOSITORY_PAGE_SIZE) return repositories;
  }
}

export function resolveDefaultSessionRepositoryId(input: {
  primaryGithubRepositoryId: string | null;
  repositoryOptions: readonly SessionRepositoryOption[];
  selectedGithubRepositoryId: string | null;
}): string | null {
  const availableRepositoryIds = new Set(
    input.repositoryOptions.map((repository) => repository.id),
  );

  if (
    input.primaryGithubRepositoryId &&
    availableRepositoryIds.has(input.primaryGithubRepositoryId)
  ) {
    return input.primaryGithubRepositoryId;
  }

  if (
    input.selectedGithubRepositoryId &&
    availableRepositoryIds.has(input.selectedGithubRepositoryId)
  ) {
    return input.selectedGithubRepositoryId;
  }

  return input.repositoryOptions[0]?.id ?? null;
}
