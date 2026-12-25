import "server-only";

import { App } from "@octokit/app";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { resolveGitHubAppConfig } from "@/features/github/config";
import type { RepositoryOnboardingState } from "@/lib/repo-onboarding/contracts";
import {
  buildRepositoryOnboardingPlan,
  type ExistingRepositoryFile,
} from "@/lib/repo-onboarding/planner";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_PATHS,
  WALLIE_AGENTS_INSTRUCTIONS_PATH,
  WALLIE_SKILL_VERSION,
  wallieSkillManifestHash,
} from "@/lib/repo-onboarding/skills";
import type { Database, Json } from "@/lib/supabase/database.types";
import { WorkspaceDeletingError } from "@/lib/workspaces/resource-operations";

type AdminClient = SupabaseClient<Database>;

type InstallationOctokit = {
  request: <T = unknown>(route: string, params?: Record<string, unknown>) => Promise<{ data: T }>;
};

type GitHubAppLike = {
  getInstallationOctokit: (installationId: number) => Promise<InstallationOctokit>;
};

type RepositoryRow = {
  default_branch: string | null;
  full_name: string;
  github_installation_id: string;
  id: string;
  is_archived: boolean;
  name: string;
  repo_id: number;
  workspace_id: string;
};

type InstallationRow = {
  installation_id: number;
};

type OnboardingRow = {
  conflict_report: unknown;
  github_repository_id: string;
  installed_skill_hash: string | null;
  installed_skill_version: number | null;
  last_error: string | null;
  setup_branch_name: string | null;
  setup_pr_number: number | null;
  setup_pr_state: string | null;
  setup_pr_url: string | null;
  status: RepositoryOnboardingState["status"];
  updated_at: string | null;
};

type GitRefResponse = {
  object: { sha: string };
};

type GitCommitResponse = {
  tree: { sha: string };
};

type PullRequestResponse = {
  html_url: string;
  number: number;
};

const setupPullRequestSnapshotSchema = z.object({
  base: z.object({ repo: z.object({ id: z.number().int().positive().safe() }) }),
  draft: z.boolean(),
  html_url: z.string().url(),
  merged: z.boolean(),
  number: z.number().int().positive().max(2_147_483_647),
  state: z.enum(["open", "closed"]),
  updated_at: z.string().datetime({ offset: true }),
});

const setupPullRequestCleanupSchema = setupPullRequestSnapshotSchema.extend({
  head: z.object({ ref: z.string().min(1), sha: z.string().min(1) }),
});

const setupPullRequestListSchema = z.array(
  setupPullRequestCleanupSchema.pick({ base: true, head: true, html_url: true, number: true }),
);

type CreatedSetupResources = {
  branchName: string;
  commitSha: string;
  prNumber?: number;
};

type SetupPullRequest = Required<CreatedSetupResources> & {
  /** False when an earlier or concurrent request opened it. */
  created: boolean;
  prUrl: string;
};

type GitHubFileContent = {
  content?: string;
  encoding?: string;
  type?: string;
};

export type StartRepositoryOnboardingResult = {
  onboarding: RepositoryOnboardingState;
  pullRequestResult?: "created" | "existing";
};

export type MarkRepositoryOnboardingReadyResult = {
  onboarding: RepositoryOnboardingState;
};

function defaultAppFactory(): GitHubAppLike {
  return new App(resolveGitHubAppConfig()) as unknown as GitHubAppLike;
}

function mapOnboardingRow(
  row: OnboardingRow | null,
  repositoryId: string,
): RepositoryOnboardingState {
  const conflictReport = Array.isArray(row?.conflict_report) ? row.conflict_report : [];
  return {
    conflictReport: conflictReport as RepositoryOnboardingState["conflictReport"],
    githubRepositoryId: repositoryId,
    installedSkillHash: row?.installed_skill_hash ?? null,
    installedSkillVersion: row?.installed_skill_version ?? null,
    lastError: row?.last_error ?? null,
    setupBranchName: row?.setup_branch_name ?? null,
    setupPrNumber: row?.setup_pr_number ?? null,
    setupPrUrl: row?.setup_pr_url ?? null,
    status: row?.status ?? "not_set_up",
    updatedAt: row?.updated_at ?? null,
  };
}

function splitRepo(fullName: string): { owner: string; repo: string } {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub repository full_name: ${fullName}`);
  }
  return { owner, repo };
}

function safeBranchSegment(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "repo"
  );
}

function readGitHubStatus(error: unknown): number | null {
  return typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status?: unknown }).status)
    : null;
}

async function loadRepository(
  admin: AdminClient,
  input: { repositoryId: string; workspaceId: string },
): Promise<{ installation: InstallationRow; repository: RepositoryRow }> {
  const { data: repository, error } = await admin
    .from("github_repositories")
    .select(
      "id, workspace_id, github_installation_id, name, full_name, repo_id, default_branch, is_archived",
    )
    .eq("id", input.repositoryId)
    .eq("workspace_id", input.workspaceId)
    .maybeSingle();

  if (error) throw error;
  if (!repository) throw new Error("Repository not found.");
  if (repository.is_archived)
    throw new Error("Wallie setup is unavailable for archived repositories.");

  const { data: installation, error: installationError } = await admin
    .from("github_installations")
    .select("installation_id")
    .eq("id", repository.github_installation_id)
    .eq("workspace_id", input.workspaceId)
    .maybeSingle();

  if (installationError) throw installationError;
  if (!installation) throw new Error("GitHub installation not found for repository.");

  return {
    installation,
    repository: repository as RepositoryRow,
  };
}

export async function markRepositoryOnboardingReady(input: {
  admin: AdminClient;
  repositoryId: string;
  workspaceId: string;
}): Promise<MarkRepositoryOnboardingReadyResult> {
  await loadRepository(input.admin, input);

  const onboarding = await upsertOnboardingState({
    admin: input.admin,
    conflictReport: [],
    installedSkillHash: wallieSkillManifestHash(),
    installedSkillVersion: WALLIE_SKILL_VERSION,
    lastError: null,
    repositoryId: input.repositoryId,
    setupBranchName: null,
    setupPrNumber: null,
    setupPrUrl: null,
    status: "ready",
    workspaceId: input.workspaceId,
  });

  return { onboarding };
}

const ONBOARDING_COLUMNS =
  "github_repository_id, status, setup_branch_name, setup_pr_number, setup_pr_state, setup_pr_url, installed_skill_version, installed_skill_hash, conflict_report, last_error, updated_at";

async function loadOnboardingRow(input: {
  admin: AdminClient;
  repositoryId: string;
  workspaceId: string;
}): Promise<OnboardingRow | null> {
  const { data, error } = await input.admin
    .from("repository_onboarding_status")
    .select(ONBOARDING_COLUMNS)
    .eq("workspace_id", input.workspaceId)
    .eq("github_repository_id", input.repositoryId)
    .maybeSingle();

  if (error) throw error;
  return data as OnboardingRow | null;
}

/** A merged PR that left conflicts behind keeps the row in `conflict`, but its work is done. */
function hasInFlightSetupPullRequest(row: OnboardingRow | null): boolean {
  return Boolean(
    row &&
    (row.status === "pr_open" || row.status === "conflict") &&
    row.setup_pr_state !== "merged" &&
    row.setup_branch_name &&
    row.setup_pr_number &&
    row.setup_pr_url,
  );
}

type OnboardingStateWrite = {
  admin: AdminClient;
  conflictReport?: unknown;
  installedSkillHash?: string | null;
  installedSkillVersion?: number | null;
  lastError?: string | null;
  repositoryId: string;
  setupBranchName?: string | null;
  setupPrNumber?: number | null;
  setupPrUrl?: string | null;
  status: RepositoryOnboardingState["status"];
  workspaceId: string;
};

function onboardingStateValues(input: OnboardingStateWrite) {
  return {
    conflict_report: (input.conflictReport ?? []) as Json,
    github_repository_id: input.repositoryId,
    installed_skill_hash: input.installedSkillHash ?? null,
    installed_skill_version: input.installedSkillVersion ?? null,
    last_error: input.lastError ?? null,
    setup_branch_name: input.setupBranchName ?? null,
    setup_pr_number: input.setupPrNumber ?? null,
    setup_pr_url: input.setupPrUrl ?? null,
    status: input.status,
    workspace_id: input.workspaceId,
  };
}

async function upsertOnboardingState(
  input: OnboardingStateWrite,
): Promise<RepositoryOnboardingState> {
  await assertWorkspaceAllowsSetup(input.admin, input.workspaceId);
  const { data, error } = await input.admin
    .from("repository_onboarding_status")
    .upsert(onboardingStateValues(input), { onConflict: "workspace_id,github_repository_id" })
    .select(ONBOARDING_COLUMNS)
    .single();

  throwOnboardingWriteError(error);
  return mapOnboardingRow(data as OnboardingRow, input.repositoryId);
}

/**
 * Reserve the setup branch before anything is created on GitHub, unless another
 * request changed the setup state since `previous` was read. A request that finds
 * a reserved branch without a PR continues on it, and GitHub allows only one open
 * PR per branch, so overlapping and retried requests cannot leave two.
 */
async function reserveSetupBranch(input: {
  admin: AdminClient;
  branchName: string;
  previous: OnboardingRow | null;
  repositoryId: string;
  workspaceId: string;
}): Promise<boolean> {
  await assertWorkspaceAllowsSetup(input.admin, input.workspaceId);
  const table = input.admin.from("repository_onboarding_status");
  if (!input.previous) {
    const { data, error } = await table
      .upsert(
        onboardingStateValues({
          admin: input.admin,
          repositoryId: input.repositoryId,
          setupBranchName: input.branchName,
          status: "not_set_up",
          workspaceId: input.workspaceId,
        }),
        { ignoreDuplicates: true, onConflict: "workspace_id,github_repository_id" },
      )
      .select("setup_branch_name")
      .maybeSingle();
    throwOnboardingWriteError(error);
    return data !== null;
  }
  const { setup_branch_name: branchName, setup_pr_number: prNumber } = input.previous;
  let update = table
    .update({ setup_branch_name: input.branchName, setup_pr_number: null, setup_pr_url: null })
    .eq("workspace_id", input.workspaceId)
    .eq("github_repository_id", input.repositoryId);
  update = branchName
    ? update.eq("setup_branch_name", branchName)
    : update.is("setup_branch_name", null);
  update = prNumber ? update.eq("setup_pr_number", prNumber) : update.is("setup_pr_number", null);
  const { data, error } = await update.select("setup_branch_name").maybeSingle();
  throwOnboardingWriteError(error);
  return data !== null;
}

/** Track the PR of a reserved branch. Returns false when the reservation is gone or already used. */
async function trackSetupPullRequest(
  input: OnboardingStateWrite & { setupBranchName: string },
): Promise<boolean> {
  await assertWorkspaceAllowsSetup(input.admin, input.workspaceId);
  const { data, error } = await input.admin
    .from("repository_onboarding_status")
    .update(onboardingStateValues(input))
    .eq("workspace_id", input.workspaceId)
    .eq("github_repository_id", input.repositoryId)
    .eq("setup_branch_name", input.setupBranchName)
    .is("setup_pr_number", null)
    .select("setup_pr_number")
    .maybeSingle();
  throwOnboardingWriteError(error);
  return data !== null;
}

function throwOnboardingWriteError(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  if (
    error.code === "P0010" ||
    (error.code === "23503" && error.message === "Workspace not found.")
  )
    throw new WorkspaceDeletingError();
  throw error;
}

async function assertWorkspaceAllowsSetup(admin: AdminClient, workspaceId: string) {
  const { data, error } = await admin
    .from("workspaces")
    .select("deletion_requested_at")
    .eq("id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.deletion_requested_at) throw new WorkspaceDeletingError();
}

/** Saving the identity first makes webhooks authoritative during this read. */
async function refreshSetupPullRequest(input: {
  admin: AdminClient;
  branchName: string;
  githubRepoId: number;
  octokit: InstallationOctokit;
  owner: string;
  prNumber: number;
  repo: string;
  repositoryId: string;
  workspaceId: string;
}): Promise<StartRepositoryOnboardingResult> {
  const readSnapshot = async () => {
    const { data } = await input.octokit.request<unknown>(
      "GET /repos/{owner}/{repo}/pulls/{pull_number}",
      { owner: input.owner, repo: input.repo, pull_number: input.prNumber },
    );
    const snapshot = setupPullRequestSnapshotSchema.parse(data);
    if (snapshot.number !== input.prNumber)
      throw new Error("GitHub returned a different setup PR.");
    if (snapshot.base.repo.id !== input.githubRepoId)
      throw new Error("GitHub returned a different setup repository.");
    return snapshot;
  };
  const snapshot = await readSnapshot();
  await assertWorkspaceAllowsSetup(input.admin, input.workspaceId);
  const { error } = await input.admin.rpc("apply_github_pull_request_event", {
    target_workspace_id: input.workspaceId,
    target_repository_id: input.repositoryId,
    target_branch_name: input.branchName,
    source_pull_request_number: snapshot.number,
    source_pull_request_url: snapshot.html_url,
    source_pull_request_state: snapshot.merged ? "merged" : snapshot.state,
    source_is_draft: snapshot.draft,
    source_updated_at: snapshot.updated_at,
  });
  throwOnboardingWriteError(error);

  const { data: token, error: observationError } = await input.admin.rpc(
    "begin_github_pull_request_observation",
    {
      target_workspace_id: input.workspaceId,
      target_repository_id: input.repositoryId,
      target_branch_name: input.branchName,
      source_pull_request_number: snapshot.number,
      source_pull_request_state: snapshot.merged ? "merged" : snapshot.state,
      source_is_draft: snapshot.draft,
      source_updated_at: snapshot.updated_at,
    },
  );
  throwOnboardingWriteError(observationError);
  if (token) {
    // The first GET discovered the tie. Only a read begun after the database
    // reservation can receive authority to resolve it.
    const observed = await readSnapshot();
    await assertWorkspaceAllowsSetup(input.admin, input.workspaceId);
    const { error: finishError } = await input.admin.rpc("finish_github_pull_request_observation", {
      target_workspace_id: input.workspaceId,
      target_repository_id: input.repositoryId,
      target_branch_name: input.branchName,
      source_pull_request_number: observed.number,
      source_pull_request_url: observed.html_url,
      source_pull_request_state: observed.merged ? "merged" : observed.state,
      source_is_draft: observed.draft,
      source_updated_at: observed.updated_at,
      observation_token: token,
    });
    throwOnboardingWriteError(finishError);
  }
  return { onboarding: mapOnboardingRow(await loadOnboardingRow(input), input.repositoryId) };
}

async function cleanupCreatedSetupResources(input: {
  githubRepoId: number;
  octokit: InstallationOctokit;
  owner: string;
  repo: string;
  created: CreatedSetupResources;
}) {
  const request = { signal: AbortSignal.timeout(10_000) };
  const ref = `heads/${input.created.branchName}`;
  const assertOwnedRef = async () => {
    const { data } = await input.octokit.request<GitRefResponse>(
      "GET /repos/{owner}/{repo}/git/ref/{ref}",
      { owner: input.owner, repo: input.repo, ref, request },
    );
    if (data.object.sha !== input.created.commitSha)
      throw new Error("Setup ref ownership changed.");
  };
  try {
    await assertOwnedRef();
    if (input.created.prNumber !== undefined) {
      const { data } = await input.octokit.request<unknown>(
        "GET /repos/{owner}/{repo}/pulls/{pull_number}",
        { owner: input.owner, repo: input.repo, pull_number: input.created.prNumber, request },
      );
      const pr = setupPullRequestCleanupSchema.parse(data);
      if (
        pr.number !== input.created.prNumber ||
        pr.base.repo.id !== input.githubRepoId ||
        pr.head.ref !== input.created.branchName ||
        pr.head.sha !== input.created.commitSha ||
        pr.merged
      )
        throw new Error("Setup PR ownership changed.");
      if (pr.state === "open") {
        await input.octokit.request("PATCH /repos/{owner}/{repo}/pulls/{pull_number}", {
          owner: input.owner,
          repo: input.repo,
          pull_number: pr.number,
          state: "closed",
          request,
        });
      }
      await assertOwnedRef();
    }
    await input.octokit.request("DELETE /repos/{owner}/{repo}/git/refs/{ref}", {
      owner: input.owner,
      repo: input.repo,
      ref,
      request,
    });
  } catch (error) {
    if (readGitHubStatus(error) !== 404 || input.created.prNumber !== undefined) {
      console.error("Setup branch cleanup failed; the branch may require manual removal.", {
        repository: `${input.owner}/${input.repo}`,
        branch: input.created.branchName,
        ...(input.created.prNumber !== undefined
          ? { pullRequestNumber: input.created.prNumber }
          : {}),
      });
    }
  }
}

async function readExistingFile(input: {
  octokit: InstallationOctokit;
  owner: string;
  path: string;
  ref: string;
  repo: string;
}): Promise<ExistingRepositoryFile> {
  try {
    const { data } = await input.octokit.request<GitHubFileContent | GitHubFileContent[]>(
      "GET /repos/{owner}/{repo}/contents/{path}",
      {
        owner: input.owner,
        path: input.path,
        ref: input.ref,
        repo: input.repo,
      },
    );

    if (Array.isArray(data) || data.type !== "file") {
      return { content: null, exists: true, path: input.path };
    }

    const content =
      data.encoding === "base64" && data.content
        ? Buffer.from(data.content.replace(/\s/g, ""), "base64").toString("utf8")
        : null;

    return { content, exists: true, path: input.path };
  } catch (error) {
    if (readGitHubStatus(error) === 404) {
      return { content: null, exists: false, path: input.path };
    }
    return {
      content: null,
      error: error instanceof Error ? error.message : String(error),
      exists: false,
      path: input.path,
    };
  }
}

/** The PR of a setup branch, whatever its state. */
async function findSetupPullRequest(input: {
  branchName: string;
  githubRepoId: number;
  octokit: InstallationOctokit;
  owner: string;
  repo: string;
}): Promise<SetupPullRequest | null> {
  const { data } = await input.octokit.request<unknown>("GET /repos/{owner}/{repo}/pulls", {
    head: `${input.owner}:${input.branchName}`,
    owner: input.owner,
    per_page: 10,
    repo: input.repo,
    state: "all",
  });
  const pr = setupPullRequestListSchema
    .parse(data)
    .find(
      (candidate) =>
        candidate.head.ref === input.branchName && candidate.base.repo.id === input.githubRepoId,
    );
  return pr
    ? {
        branchName: input.branchName,
        commitSha: pr.head.sha,
        created: false,
        prNumber: pr.number,
        prUrl: pr.html_url,
      }
    : null;
}

/** Returns null when another request reserved the setup first. */
async function createSetupPullRequest(input: {
  assertWorkspaceActive: () => Promise<void>;
  baseBranch: string;
  deletePaths: readonly string[];
  files: readonly { content: string; path: string }[];
  githubRepoId: number;
  octokit: InstallationOctokit;
  owner: string;
  repo: string;
  repositoryName: string;
  reserveBranch: (branchName: string) => Promise<boolean>;
  /** Set when an earlier request reserved this branch and tracked no PR for it. */
  reservedBranchName: string | null;
}): Promise<SetupPullRequest | null> {
  const branchName =
    input.reservedBranchName ??
    `wallie/setup-${safeBranchSegment(input.repositoryName)}-${Date.now().toString(36)}`;

  const { data: baseRef } = await input.octokit.request<GitRefResponse>(
    "GET /repos/{owner}/{repo}/git/ref/{ref}",
    {
      owner: input.owner,
      ref: `heads/${input.baseBranch}`,
      repo: input.repo,
    },
  );

  const { data: baseCommit } = await input.octokit.request<GitCommitResponse>(
    "GET /repos/{owner}/{repo}/git/commits/{commit_sha}",
    {
      commit_sha: baseRef.object.sha,
      owner: input.owner,
      repo: input.repo,
    },
  );

  await input.assertWorkspaceActive();
  const { data: tree } = await input.octokit.request<{ sha: string }>(
    "POST /repos/{owner}/{repo}/git/trees",
    {
      base_tree: baseCommit.tree.sha,
      owner: input.owner,
      repo: input.repo,
      tree: [
        ...input.files.map((file) => ({
          content: file.content,
          mode: "100644",
          path: file.path,
          type: "blob",
        })),
        // A null sha removes the path from the base tree.
        ...input.deletePaths.map((path) => ({ mode: "100644", path, sha: null, type: "blob" })),
      ],
    },
  );

  await input.assertWorkspaceActive();
  const { data: commit } = await input.octokit.request<{ sha: string }>(
    "POST /repos/{owner}/{repo}/git/commits",
    {
      message: "chore: set up Wallie workflow skills",
      owner: input.owner,
      parents: [baseRef.object.sha],
      repo: input.repo,
      tree: tree.sha,
    },
  );

  await input.assertWorkspaceActive();
  if (!input.reservedBranchName && !(await input.reserveBranch(branchName))) return null;
  let commitSha = commit.sha;
  try {
    await input.octokit.request("POST /repos/{owner}/{repo}/git/refs", {
      owner: input.owner,
      ref: `refs/heads/${branchName}`,
      repo: input.repo,
      sha: commitSha,
    });
  } catch (error) {
    if (!input.reservedBranchName || readGitHubStatus(error) !== 422) throw error;
    // The request that reserved the branch had already created it.
    const { data: ref } = await input.octokit.request<GitRefResponse>(
      "GET /repos/{owner}/{repo}/git/ref/{ref}",
      { owner: input.owner, ref: `heads/${branchName}`, repo: input.repo },
    );
    commitSha = ref.object.sha;
  }

  try {
    await input.assertWorkspaceActive();
  } catch (error) {
    await cleanupCreatedSetupResources({
      ...input,
      created: { branchName, commitSha },
    });
    throw error;
  }
  try {
    const { data: pr } = await input.octokit.request<PullRequestResponse>(
      "POST /repos/{owner}/{repo}/pulls",
      {
        base: input.baseBranch,
        body: [
          "Wallie setup adds or updates repo-local workflow skills so cloud agents can run the same mechanics every time.",
          "",
          "This PR only writes missing files or exact Wallie-owned legacy defaults, and removes retired Wallie skills only when they still match a version Wallie wrote. User-edited skill files are never overwritten or removed.",
        ].join("\n"),
        head: branchName,
        owner: input.owner,
        repo: input.repo,
        title: "Set up Wallie workflow skills",
      },
    );
    return { branchName, commitSha, created: true, prNumber: pr.number, prUrl: pr.html_url };
  } catch (error) {
    // GitHub refuses a second PR for the branch, so another request opened it.
    const existing =
      readGitHubStatus(error) === 422 ? await findSetupPullRequest({ ...input, branchName }) : null;
    if (!existing) throw error;
    return existing;
  }
}

export async function startRepositoryOnboarding(input: {
  admin: AdminClient;
  githubAppFactory?: () => GitHubAppLike;
  repositoryId: string;
  workspaceId: string;
}): Promise<StartRepositoryOnboardingResult> {
  const { installation, repository } = await loadRepository(input.admin, input);
  const { owner, repo } = splitRepo(repository.full_name);
  const app = (input.githubAppFactory ?? defaultAppFactory)();
  const octokit = await app.getInstallationOctokit(installation.installation_id);
  const baseBranch = repository.default_branch ?? "main";
  const paths = [
    ...DEFAULT_WALLIE_SKILLS.map((entry) => entry.path),
    WALLIE_AGENTS_INSTRUCTIONS_PATH,
    ...RETIRED_WALLIE_SKILL_PATHS,
  ];

  const existingFiles = await Promise.all(
    paths.map((path) => readExistingFile({ octokit, owner, path, ref: baseBranch, repo })),
  );
  const plan = buildRepositoryOnboardingPlan({
    existingFiles,
    skillVersion: WALLIE_SKILL_VERSION,
  });
  const existingOnboarding = await loadOnboardingRow(input);
  const hasChanges = plan.filesToCreate.length > 0 || plan.filesToDelete.length > 0;

  if (hasChanges && hasInFlightSetupPullRequest(existingOnboarding)) {
    const result = await refreshSetupPullRequest({
      ...input,
      octokit,
      owner,
      repo,
      branchName: existingOnboarding!.setup_branch_name!,
      githubRepoId: repository.repo_id,
      prNumber: existingOnboarding!.setup_pr_number!,
    });
    return result.onboarding.setupPrNumber === existingOnboarding!.setup_pr_number
      ? { ...result, pullRequestResult: "existing" }
      : result;
  }

  if (plan.conflicts.length > 0 && !hasChanges) {
    const onboarding = await upsertOnboardingState({
      admin: input.admin,
      conflictReport: plan.conflicts,
      installedSkillHash: null,
      installedSkillVersion: null,
      repositoryId: input.repositoryId,
      status: "conflict",
      workspaceId: input.workspaceId,
    });
    return { onboarding };
  }

  if (!hasChanges) {
    const onboarding = await upsertOnboardingState({
      admin: input.admin,
      conflictReport: [],
      installedSkillHash: plan.manifestHash,
      installedSkillVersion: plan.skillVersion,
      repositoryId: input.repositoryId,
      status: "ready",
      workspaceId: input.workspaceId,
    });
    return { onboarding };
  }

  const reservedBranchName =
    existingOnboarding?.setup_pr_number === null ? existingOnboarding.setup_branch_name : null;
  // Request failures must not overwrite a setup identity saved by this or a
  // concurrent request. Surface them to the caller and leave saved state intact.
  const pr =
    (reservedBranchName
      ? await findSetupPullRequest({
          branchName: reservedBranchName,
          githubRepoId: repository.repo_id,
          octokit,
          owner,
          repo,
        })
      : null) ??
    (await createSetupPullRequest({
      assertWorkspaceActive: () => assertWorkspaceAllowsSetup(input.admin, input.workspaceId),
      baseBranch,
      deletePaths: plan.filesToDelete,
      files: plan.filesToCreate,
      githubRepoId: repository.repo_id,
      octokit,
      owner,
      repo,
      repositoryName: repository.name,
      reserveBranch: (branchName) =>
        reserveSetupBranch({ ...input, branchName, previous: existingOnboarding }),
      reservedBranchName,
    }));
  const savedState = (current: OnboardingRow | null): StartRepositoryOnboardingResult => ({
    onboarding: mapOnboardingRow(current, input.repositoryId),
    ...(hasInFlightSetupPullRequest(current) ? { pullRequestResult: "existing" as const } : {}),
  });
  // A concurrent request is setting this repository up. Its PR may not exist yet.
  if (!pr) return savedState(await loadOnboardingRow(input));

  const cleanupCreated = () =>
    cleanupCreatedSetupResources({
      githubRepoId: repository.repo_id,
      octokit,
      owner,
      repo,
      created: pr,
    });
  let tracked: boolean;
  try {
    tracked = await trackSetupPullRequest({
      admin: input.admin,
      conflictReport: plan.conflicts,
      installedSkillHash: plan.conflicts.length === 0 ? plan.manifestHash : null,
      installedSkillVersion: plan.conflicts.length === 0 ? plan.skillVersion : null,
      repositoryId: input.repositoryId,
      setupBranchName: pr.branchName,
      setupPrNumber: pr.prNumber,
      setupPrUrl: pr.prUrl,
      status: plan.conflicts.length > 0 ? "conflict" : "pr_open",
      workspaceId: input.workspaceId,
    });
  } catch (error) {
    if (error instanceof WorkspaceDeletingError) await cleanupCreated();
    throw error;
  }
  if (!tracked) {
    const current = await loadOnboardingRow(input);
    if (current?.setup_pr_number !== pr.prNumber) {
      // The setup state moved on without this PR, for example because a member
      // marked the repository ready. Remove it and answer with the saved state.
      await cleanupCreated();
      return savedState(current);
    }
  }
  const result = await refreshSetupPullRequest({
    ...input,
    octokit,
    owner,
    repo,
    branchName: pr.branchName,
    githubRepoId: repository.repo_id,
    prNumber: pr.prNumber,
  });
  return result.onboarding.setupPrNumber === pr.prNumber
    ? { ...result, pullRequestResult: pr.created ? "created" : "existing" }
    : result;
}
