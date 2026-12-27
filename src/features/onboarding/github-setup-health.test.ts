import { describe, expect, it } from "vitest";

import type { WorkspaceGitHubData } from "@/features/github/data";
import { onboardingData, repository } from "@/features/onboarding/fixtures";
import { repositoryZeroState } from "@/features/onboarding/github-setup-health";
import { applyGitHubSetupHealth } from "@/features/onboarding/repository-health";

const installation: NonNullable<WorkspaceGitHubData["installation"]> = {
  id: "installation-row",
  installationId: 42,
  installationUrl: "https://github.com/settings/installations/42",
  suspended: false,
  targetName: "acme",
  targetType: "Organization",
  updatedAt: "2026-05-16T18:00:00.000Z",
};

describe("repositoryZeroState", () => {
  it("asks for GitHub before an installation exists", () => {
    expect(repositoryZeroState({ installation: null, repositories: [] })).toBe("no-github");
  });

  it("asks for repositories when the installation lists none or only archived ones", () => {
    expect(repositoryZeroState({ installation, repositories: [] })).toBe("no-repositories");
    expect(
      repositoryZeroState({
        installation,
        repositories: [repository("old", { isArchived: true })],
      }),
    ).toBe("no-repositories");
  });

  it("has no zero state once an active repository is listed", () => {
    expect(
      repositoryZeroState({
        installation,
        repositories: [repository("old", { isArchived: true }), repository("repo-1")],
      }),
    ).toBeNull();
  });
});

describe("applyGitHubSetupHealth", () => {
  it("derives installation and repository health from refreshed GitHub data", () => {
    const data = onboardingData();
    const health = applyGitHubSetupHealth(
      data.setupHealth,
      {
        ...data.github,
        installation: { ...installation, suspended: true },
        repositories: [repository("repo-1")],
      },
      "repo-1",
    );

    expect(health.githubInstallation).toEqual({
      connected: false,
      installationId: 42,
      status: "present",
      suspended: true,
      targetName: "acme",
      updatedAt: "2026-05-16T18:00:00.000Z",
    });
    expect(health.selectedRepository).toMatchObject({ configured: true, repositoryId: "repo-1" });
    expect(health.sandboxConnection).toBe(data.setupHealth.sandboxConnection);
  });
});
