import "server-only";

import { randomUUID } from "node:crypto";

import { App } from "@octokit/app";

import { resolveGitHubAppConfig } from "@/features/github/config";
import { GitHubConnectError } from "@/features/github/connect-errors";
import type {
  GitHubInstallationSummary,
  GitHubRepositorySummary,
} from "@/features/github/contracts";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { readAllRows, sortByFullName } from "@/lib/supabase/read-all-rows";

type GitHubRepository = {
  archived: boolean;
  default_branch: string | null;
  description: string | null;
  full_name: string;
  html_url: string;
  id: number;
  language: string | null;
  name: string;
  private: boolean;
};
type RepositoryRow = Pick<
  Tables<"github_repositories">,
  | "default_branch"
  | "default_programming_language"
  | "description"
  | "full_name"
  | "html_url"
  | "id"
  | "is_archived"
  | "name"
  | "private"
  | "repo_id"
>;
type RepositoryInsert = Database["public"]["Tables"]["github_repositories"]["Insert"];

const installationSelect =
  "id, app_id, installation_id, installation_url, permissions, suspended, target_name, target_type, updated_at, workspace_id";
const repositorySelect =
  "id, repo_id, name, full_name, private, html_url, description, default_programming_language, default_branch, is_archived";

const REMOVAL_BATCH_SIZE = 200;

let githubAppSingleton: App | null = null;

export function createGitHubApp(input: Record<string, string | undefined> = process.env) {
  if (githubAppSingleton && input === process.env) {
    return githubAppSingleton;
  }

  const config = resolveGitHubAppConfig(input);
  const app = new App(config);

  if (input === process.env) {
    githubAppSingleton = app;
  }

  return app;
}

export async function resolveGitHubInstallSlug(
  input: Record<string, string | undefined> = process.env,
) {
  const app = createGitHubApp(input);
  const { data } = await app.octokit.request("GET /app");

  if (!data) {
    throw new Error("GitHub App metadata request returned no data.");
  }

  return data.slug;
}

async function listInstallationRepositories(
  installationId: number,
  input: Record<string, string | undefined> = process.env,
) {
  const app = createGitHubApp(input);
  const octokit = await app.getInstallationOctokit(installationId);
  const repositories: GitHubRepository[] = [];
  let page = 1;

  while (true) {
    const response = await octokit.request("GET /installation/repositories", {
      page,
      per_page: 100,
    });
    const pageRepositories = response.data.repositories as GitHubRepository[];

    repositories.push(...pageRepositories);

    if (pageRepositories.length < 100) {
      break;
    }

    page += 1;
  }

  return repositories;
}

export async function fetchGitHubInstallationFromApp(
  installationId: number,
  input: Record<string, string | undefined> = process.env,
) {
  const app = createGitHubApp(input);
  const { data } = await app.octokit.request("GET /app/installations/{installation_id}", {
    installation_id: installationId,
  });

  return data;
}

function mapInstallationSummary(
  row: Pick<
    Tables<"github_installations">,
    | "app_id"
    | "id"
    | "installation_id"
    | "installation_url"
    | "permissions"
    | "suspended"
    | "target_name"
    | "target_type"
    | "updated_at"
  >,
): GitHubInstallationSummary {
  return {
    appId: row.app_id,
    id: row.id,
    installationId: row.installation_id,
    installationUrl: row.installation_url,
    permissions: (row.permissions ?? {}) as Record<string, unknown>,
    suspended: row.suspended,
    targetName: row.target_name,
    targetType: row.target_type,
    updatedAt: row.updated_at,
  };
}

function mapRepositorySummary(row: RepositoryRow): GitHubRepositorySummary {
  return {
    defaultBranch: row.default_branch,
    defaultProgrammingLanguage: row.default_programming_language,
    description: row.description,
    fullName: row.full_name,
    htmlUrl: row.html_url,
    id: row.id,
    isArchived: row.is_archived,
    isPrivate: row.private,
    name: row.name,
    repoId: row.repo_id,
  };
}

type UpsertGitHubInstallationInput = {
  installationId: number;
  workspaceId: string;
};

function resolveGitHubInstallationTargetName(
  installation: Awaited<ReturnType<typeof fetchGitHubInstallationFromApp>>,
) {
  if (installation.account && "login" in installation.account) {
    return installation.account.login;
  }

  if (installation.account && "slug" in installation.account) {
    return installation.account.slug;
  }

  return "unknown";
}

export async function upsertGitHubInstallationForWorkspace(
  values: UpsertGitHubInstallationInput,
  input: Record<string, string | undefined> = process.env,
) {
  const admin = createSupabaseAdminClient(input);
  // One installation may be linked to many workspaces, so only this workspace's
  // own row matters here. The callback has already proven, for this link, that
  // the requester manages the workspace and owns the GitHub account or
  // organization; that proof never depends on whether other workspaces use it.
  async function findExistingInstallation() {
    const { data: existingRows, error } = await admin
      .from("github_installations")
      .select(installationSelect)
      .eq("workspace_id", values.workspaceId);

    if (error) {
      throw error;
    }

    if ((existingRows ?? []).some((row) => row.installation_id !== values.installationId)) {
      throw new GitHubConnectError(
        "workspace_has_other_installation",
        "Disconnect this workspace from its current GitHub installation before connecting a different one.",
      );
    }

    return existingRows?.[0];
  }

  const existingInstallation = await findExistingInstallation();
  const installation = await fetchGitHubInstallationFromApp(values.installationId, input);
  const metadata = {
    app_id: installation.app_id,
    installation_url: installation.html_url,
    permissions: installation.permissions,
    suspended: Boolean(installation.suspended_at),
    target_name: resolveGitHubInstallationTargetName(installation),
    target_type: installation.target_type,
  };

  async function refreshExistingInstallation(recordId: string) {
    const { data, error } = await admin
      .from("github_installations")
      .update(metadata)
      .eq("id", recordId)
      .eq("workspace_id", values.workspaceId)
      .eq("installation_id", values.installationId)
      .select(installationSelect)
      .single();

    if (error) {
      throw error;
    }

    return mapInstallationSummary(data);
  }

  if (existingInstallation) {
    return refreshExistingInstallation(existingInstallation.id);
  }

  const { data, error } = await admin
    .from("github_installations")
    .insert({
      ...metadata,
      id: randomUUID(),
      installation_id: values.installationId,
      workspace_id: values.workspaceId,
    })
    .select(installationSelect)
    .single();

  if (error?.code === "23505") {
    // The one-installation-per-workspace constraint arbitrates concurrent claims.
    // Refresh only if the winner claimed this exact installation.
    const concurrentInstallation = await findExistingInstallation();
    if (concurrentInstallation) {
      return refreshExistingInstallation(concurrentInstallation.id);
    }
  }

  if (error) {
    throw error;
  }

  return mapInstallationSummary(data!);
}

/**
 * Unlinks the GitHub installation from one workspace. Only this workspace's
 * installation row is deleted, with its repository copies (FK cascades on
 * `github_repositories`); other workspaces linked to the same installation keep
 * theirs, and the App stays installed on GitHub. Returns whether a row existed.
 */
export async function disconnectGitHubInstallationForWorkspace(
  workspaceId: string,
  input: Record<string, string | undefined> = process.env,
) {
  const { data, error } = await createSupabaseAdminClient(input)
    .from("github_installations")
    .delete()
    .eq("workspace_id", workspaceId)
    .select("id");

  if (error) {
    throw error;
  }

  return (data ?? []).length > 0;
}

export async function syncGitHubRepositoriesForWorkspace(
  values: {
    installationId: number;
    workspaceId: string;
  },
  input: Record<string, string | undefined> = process.env,
) {
  const admin = createSupabaseAdminClient(input);
  const { data: installationRow, error: installationError } = await admin
    .from("github_installations")
    .select(installationSelect)
    .eq("workspace_id", values.workspaceId)
    .eq("installation_id", values.installationId)
    .single();

  if (installationError) {
    throw installationError;
  }

  // An installation can have more repositories than one response holds.
  const existingRepos = await readAllRows<{ repo_id: number }>((limit, after) => {
    const page = admin
      .from("github_repositories")
      .select("repo_id")
      .eq("github_installation_id", installationRow.id)
      .order("repo_id", { ascending: true })
      .limit(limit);
    return after ? page.gt("repo_id", after.repo_id) : page;
  });

  // List after reading the rows: a repository another sync adds while this
  // listing is in flight is then never treated as removed.
  const repositories = await listInstallationRepositories(values.installationId, input);
  const existingRepoIds = new Set(existingRepos.map((repo) => repo.repo_id));
  const currentRepoIds = new Set(repositories.map((repo) => repo.id));

  if (repositories.length > 0) {
    // Postgres supplies both the ID and the current default factory on insert.
    // Conflict updates leave those identities alone.
    const repositoryRows = repositories.map((repo) => ({
      default_branch: repo.default_branch ?? null,
      default_programming_language: repo.language ?? null,
      description: repo.description ?? null,
      full_name: repo.full_name,
      github_installation_id: installationRow.id,
      html_url: repo.html_url,
      is_archived: repo.archived,
      name: repo.name,
      private: repo.private,
      repo_id: repo.id,
      workspace_id: values.workspaceId,
    })) satisfies Omit<RepositoryInsert, "factory_id">[];
    const { error: upsertError } = await admin
      .from("github_repositories")
      .upsert(repositoryRows as RepositoryInsert[], {
        onConflict: "github_installation_id,repo_id",
      });

    if (upsertError?.code === "P0011") {
      // An archived default rejects new rows and rolls back the entire upsert.
      // UPDATE refreshes known rows without recreating any that were removed
      // after our read. Removals still run below.
      for (const { github_installation_id, repo_id, workspace_id, ...metadata } of repositoryRows) {
        if (!existingRepoIds.has(repo_id)) continue;
        const { error } = await admin
          .from("github_repositories")
          .update(metadata)
          .eq("github_installation_id", github_installation_id)
          .eq("workspace_id", workspace_id)
          .eq("repo_id", repo_id);
        if (error) throw error;
      }
    } else if (upsertError) {
      throw upsertError;
    }
  }

  const removedRepoIds = [...existingRepoIds].filter((repoId) => !currentRepoIds.has(repoId));

  // The ids travel in the request URL, so a large removal needs several requests.
  for (let start = 0; start < removedRepoIds.length; start += REMOVAL_BATCH_SIZE) {
    const { error: deleteError } = await admin
      .from("github_repositories")
      .delete()
      .eq("github_installation_id", installationRow.id)
      .in("repo_id", removedRepoIds.slice(start, start + REMOVAL_BATCH_SIZE));

    if (deleteError) {
      throw deleteError;
    }
  }

  const syncedRepos = await readAllRows<RepositoryRow>((limit, after) => {
    const page = admin
      .from("github_repositories")
      .select(repositorySelect)
      .eq("github_installation_id", installationRow.id)
      .order("id", { ascending: true })
      .limit(limit);
    return after ? page.gt("id", after.id) : page;
  });

  return {
    installation: mapInstallationSummary(installationRow),
    repositories: sortByFullName(syncedRepos).map(mapRepositorySummary),
  };
}
