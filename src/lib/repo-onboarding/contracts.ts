import { z } from "zod";

import type { Tables } from "@/lib/supabase/database.types";

export const CURRENT_WALLIE_SKILL_VERSION = 8;
export const REPOSITORY_SETUP_PR_RESULT_HEADER = "X-Wallie-Setup-PR-Result";

export const REPOSITORY_ONBOARDING_STATUSES = [
  "not_set_up",
  "pr_open",
  "ready",
  "conflict",
  "error",
] as const;

export type RepositoryOnboardingStatus = (typeof REPOSITORY_ONBOARDING_STATUSES)[number];

export type RepositoryOnboardingConflict = {
  path: string;
  /** `github_read_failed` appears only in saved reports: a failed read now fails the request. */
  reason: "existing_skill_differs" | "github_read_failed";
  message: string;
};

export type RepositoryOnboardingState = {
  conflictReport: RepositoryOnboardingConflict[];
  githubRepositoryId: string;
  installedSkillVersion: number | null;
  setupPrNumber: number | null;
  setupPrUrl: string | null;
  status: RepositoryOnboardingStatus;
  updatedAt: string | null;
};

export type RepositoryOnboardingRow = Pick<
  Tables<"repository_onboarding_status">,
  | "conflict_report"
  | "installed_skill_version"
  | "setup_pr_number"
  | "setup_pr_url"
  | "status"
  | "updated_at"
>;

export function mapRepositoryOnboardingRow(
  row: RepositoryOnboardingRow | null | undefined,
  repositoryId: string,
): RepositoryOnboardingState {
  return {
    conflictReport: Array.isArray(row?.conflict_report)
      ? (row.conflict_report as RepositoryOnboardingConflict[])
      : [],
    githubRepositoryId: repositoryId,
    installedSkillVersion: row?.installed_skill_version ?? null,
    setupPrNumber: row?.setup_pr_number ?? null,
    setupPrUrl: row?.setup_pr_url ?? null,
    // A newer release can store a status this one does not know.
    status: REPOSITORY_ONBOARDING_STATUSES.find((status) => status === row?.status) ?? "not_set_up",
    updatedAt: row?.updated_at ?? null,
  };
}

export type RepositoryOnboardingResponse = {
  onboarding: RepositoryOnboardingState;
};

export const repositoryOnboardingManualReadyPayloadSchema = z.object({
  action: z.literal("mark_ready"),
});

export const repositoryOnboardingParamsSchema = z.object({
  repositoryId: z.string().uuid("Repository id is invalid."),
  workspaceId: z.string().uuid("Workspace id is invalid."),
});
