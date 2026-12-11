import "server-only";

import { z } from "zod";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/*
 * GitHub deployment statuses as factory deployment observations.
 *
 * A hosting provider with a GitHub integration (Vercel's Git integration, for
 * example) reports each deployment to GitHub; the factory's GitHub App
 * receives the signed `deployment_status` webhook and Wallie records it under
 * the built-in GitHub source for that repository and environment. Only the
 * tracked environment creates that source; see
 * docs/architecture/factory-outcomes.md.
 */

/** The one environment whose first GitHub deployment status turns tracking on. */
export const githubTrackedDeploymentEnvironment = "production";

const environmentPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const shaPattern = /^[a-f0-9]{40}$/;

/**
 * GitHub environment names are free text ("Production", "Preview – app").
 * Wallie stores lowercase slugs: other characters become "-", leading
 * punctuation is dropped, and the result is at most 64 characters.
 */
export function normalizeGitHubEnvironment(name: string): string | null {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return environmentPattern.test(slug) ? slug : null;
}

export type GitHubDeploymentOutcome = "pending" | "failed" | "succeeded";

/**
 * Maps a GitHub deployment status state. `inactive` (a newer deployment
 * replaced this one) and unknown states are not outcomes and return null.
 */
export function githubDeploymentOutcome(state: string): GitHubDeploymentOutcome | null {
  switch (state) {
    case "success":
      return "succeeded";
    case "failure":
    case "error":
      return "failed";
    case "pending":
    case "queued":
    case "in_progress":
      return "pending";
    default:
      return null;
  }
}

export type GitHubDeploymentStatus = {
  installationId: number;
  githubRepositoryId: number;
  repositoryFullName: string;
  deploymentId: number;
  statusId: number;
  /** Already normalized with `normalizeGitHubEnvironment`. */
  environment: string;
  outcome: GitHubDeploymentOutcome;
  sha: string;
  occurredAt: string;
};

/**
 * The commits `head` has that `base` lacks, or null when they cannot be listed
 * (a rollback, diverged history, or GitHub being unavailable).
 */
export type CompareCommits = (
  range: { base: string; head: string },
  signal: AbortSignal,
) => Promise<string[] | null>;

/** Whole-delivery budget, inside GitHub's 10-second webhook timeout. */
export const githubDeploymentDeliveryBudgetMs = 8_000;
/**
 * Every commit comparison in one delivery shares this budget, which ends
 * before the delivery's own so the writes that follow can still finish.
 */
export const githubDeploymentCompareBudgetMs = 6_500;

const id = z.string().uuid();
const ingestResultSchema = z.array(
  z.object({
    workspaceId: id,
    factoryId: id,
    repositoryId: id,
    disposition: z.enum([
      "recorded",
      "replayed",
      "stale",
      "source_revoked",
      "source_conflict",
      "untracked_environment",
    ]),
    sourceId: id.nullable(),
    deploymentId: id.nullable(),
    observationId: id.nullable(),
    outcome: z.enum(["pending", "failed", "unknown", "succeeded"]).nullable(),
    previousSourceSha: z.string().regex(shaPattern).nullable(),
  }),
);
export type GitHubDeploymentIngestResult = z.infer<typeof ingestResultSchema>[number] & {
  /** Commits credited beyond the deployed one; null when only the exact commit links. */
  includedCommits: number | null;
};

type Admin = Pick<ReturnType<typeof createSupabaseAdminClient>, "rpc">;

/** The most commits one deployment credits; a longer range keeps the first ones GitHub lists. */
export const maxIncludedCommits = 1_000;

/**
 * Records one GitHub deployment status for every active factory linked to the
 * repository. A successful deployment then credits the merges it shipped: the
 * commits between the factory's previous successful deployment and this one.
 * When that list is unavailable the deployment still links its exact commit.
 */
export async function ingestGitHubDeploymentStatus(
  status: GitHubDeploymentStatus,
  options: { compareCommits?: CompareCommits; admin?: Admin; signal?: AbortSignal } = {},
): Promise<GitHubDeploymentIngestResult[]> {
  if (
    !environmentPattern.test(status.environment) ||
    !shaPattern.test(status.sha) ||
    status.environment !== githubTrackedDeploymentEnvironment
  ) {
    return [];
  }
  const admin = options.admin ?? createSupabaseAdminClient();
  const signal = options.signal ?? AbortSignal.timeout(githubDeploymentDeliveryBudgetMs);
  const compareSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(githubDeploymentCompareBudgetMs),
  ]);
  const { data, error } = await admin
    .rpc("ingest_factory_github_deployment_status", {
      p_installation_id: status.installationId,
      p_github_repository_id: status.githubRepositoryId,
      p_deployment_id: status.deploymentId,
      p_status_id: status.statusId,
      p_environment: status.environment,
      p_outcome: status.outcome,
      p_source_sha: status.sha,
      p_occurred_at: status.occurredAt,
    })
    .abortSignal(signal);
  if (error) throw new Error("Could not record the GitHub deployment status.", { cause: error });
  const parsed = ingestResultSchema.safeParse(data);
  if (!parsed.success) throw new Error("The GitHub deployment receipt was not understood.");

  const ranges = new Map<string, Promise<string[] | null>>();
  const results: GitHubDeploymentIngestResult[] = [];
  for (const result of parsed.data) {
    const base = result.previousSourceSha;
    if (
      !result.observationId ||
      result.outcome !== "succeeded" ||
      !base ||
      base === status.sha ||
      !options.compareCommits ||
      compareSignal.aborted
    ) {
      results.push({ ...result, includedCommits: null });
      continue;
    }
    if (!ranges.has(base))
      ranges.set(
        base,
        listIncludedCommits(options.compareCommits, base, status.sha, compareSignal),
      );
    const commits = await ranges.get(base)!;
    // Out of delivery time: stop enriching. The statuses are already recorded
    // and still link their exact commits; a write now could only fail.
    if (!commits || commits.length === 0 || signal.aborted) {
      results.push({ ...result, includedCommits: null });
      continue;
    }
    const recorded = await admin
      .rpc("record_factory_deployment_included_commits", {
        p_observation_id: result.observationId,
        p_shas: commits,
      })
      .abortSignal(signal);
    if (recorded.error && signal.aborted) {
      results.push({ ...result, includedCommits: null });
      continue;
    }
    if (recorded.error) {
      throw new Error("Could not record the commits a GitHub deployment shipped.", {
        cause: recorded.error,
      });
    }
    results.push({ ...result, includedCommits: commits.length });
  }
  return results;
}

async function listIncludedCommits(
  compare: CompareCommits,
  base: string,
  head: string,
  signal: AbortSignal,
) {
  try {
    const commits = await compare({ base, head }, signal);
    if (!commits) return null;
    const unique = [...new Set(commits)].filter((sha) => shaPattern.test(sha));
    return unique.slice(0, maxIncludedCommits);
  } catch {
    // Exact-commit linking still applies without the range.
    return null;
  }
}

const compareSchema = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
  total_commits: z.number().int().nonnegative(),
  commits: z.array(z.object({ sha: z.string() })),
});

const repositoryNamePattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * GitHub's compare (`GET /repos/{owner}/{repo}/compare/{base}...{head}`) with
 * a repository-scoped read token. Only a forward range counts: a rollback
 * ("behind") or diverged history returns null so the deployment links its
 * exact commit only.
 */
export function githubCompareCommits(input: {
  token: string;
  repositoryFullName: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  apiBaseUrl?: string;
}): (range: { base: string; head: string }) => Promise<string[] | null> {
  const request = input.fetch ?? fetch;
  const apiBaseUrl = input.apiBaseUrl ?? "https://api.github.com";
  return async ({ base, head }) => {
    if (
      !repositoryNamePattern.test(input.repositoryFullName) ||
      !shaPattern.test(base) ||
      !shaPattern.test(head)
    ) {
      return null;
    }
    const perPage = 100;
    const commits: string[] = [];
    for (let page = 1; commits.length < maxIncludedCommits; page += 1) {
      const response = await request(
        `${apiBaseUrl}/repos/${input.repositoryFullName}/compare/${base}...${head}?per_page=${perPage}&page=${page}`,
        {
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${input.token}`,
            "x-github-api-version": "2022-11-28",
          },
          redirect: "error",
          signal: input.signal ?? AbortSignal.timeout(10_000),
        },
      );
      if (!response.ok) return null;
      const parsed = compareSchema.safeParse(await response.json());
      if (!parsed.success) return null;
      if (parsed.data.status === "identical") return [];
      if (parsed.data.status !== "ahead") return null;
      commits.push(...parsed.data.commits.map((commit) => commit.sha));
      if (parsed.data.commits.length < perPage || commits.length >= parsed.data.total_commits)
        break;
    }
    return commits;
  };
}
