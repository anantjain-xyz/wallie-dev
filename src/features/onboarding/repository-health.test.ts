import { describe, expect, it } from "vitest";

import type { WorkspaceGitHubData, WorkspaceGitHubRepository } from "@/features/github/data";
import { profile, repository as onboardingRepository } from "@/features/onboarding/fixtures";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";

function repository(id: string, overrides: Partial<WorkspaceGitHubRepository> = {}) {
  const base = onboardingRepository(id, overrides);
  return { ...base, onboarding: { ...base.onboarding, status: "ready" as const } };
}

function github(
  primaryProfile: RepositoryProfileState | null,
  repositories: WorkspaceGitHubRepository[],
): Pick<WorkspaceGitHubData, "primaryProfile" | "repositories"> {
  return { primaryProfile, repositories };
}

describe("buildRepositorySetupHealth", () => {
  it("marks a selected repository with a matching legacy profile as configured", () => {
    const primary = profile("repo-1");

    expect(
      buildRepositorySetupHealth(
        github(primary, [repository("repo-1", { profile: primary })]),
        "repo-1",
      ),
    ).toMatchObject({
      selectedRepository: {
        configured: true,
        fullName: "acme/repo-1",
        repositoryId: "repo-1",
        status: "ready",
      },
      primaryRepositoryProfile: {
        configured: true,
        fullName: "acme/repo-1",
        repositoryId: "repo-1",
        status: "ready",
      },
      repositorySetup: {
        configured: true,
        repositoryId: "repo-1",
        status: "ready",
      },
    });
  });

  it("treats a selected repository profile as missing when primary points elsewhere", () => {
    const primary = profile("repo-2");

    expect(
      buildRepositorySetupHealth(
        github(primary, [repository("repo-1"), repository("repo-2", { profile: primary })]),
        "repo-1",
      ),
    ).toMatchObject({
      selectedRepository: {
        configured: true,
        fullName: "acme/repo-1",
        repositoryId: "repo-1",
        status: "ready",
      },
      primaryRepositoryProfile: {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      },
      repositorySetup: {
        configured: true,
        repositoryId: "repo-1",
        status: "ready",
      },
    });
  });

  it("treats an archived selected repository as missing", () => {
    const primary = profile("repo-1");

    expect(
      buildRepositorySetupHealth(
        github(primary, [repository("repo-1", { isArchived: true, profile: primary })]),
        "repo-1",
      ),
    ).toMatchObject({
      selectedRepository: {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      },
      primaryRepositoryProfile: {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      },
      repositorySetup: {
        configured: false,
        repositoryId: null,
        status: "placeholder",
      },
    });
  });
});
