// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { WorkspaceGitHubRepository } from "@/features/github/data";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData, profile, repository } from "@/features/onboarding/fixtures";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import RepositoryAnalysisStep from "@/features/onboarding/steps/repository-step";
import { mergeRepositoryOnboardingState } from "@/features/repositories/repository-setup-controls";
import type { RepositoryOnboardingState } from "@/lib/repo-onboarding/contracts";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function withHealth(data: WorkspaceOnboardingData): WorkspaceOnboardingData {
  return {
    ...data,
    setupHealth: {
      ...data.setupHealth,
      ...buildRepositorySetupHealth(data.github, data.onboarding.selectedGithubRepositoryId),
    },
  };
}

function initialData() {
  const data = onboardingData({
    onboarding: { completedSteps: ["github"], currentStep: "repository" },
  });
  data.github.installation = {
    appId: 1,
    id: "installation-1",
    installationId: 1,
    installationUrl: "https://github.com/settings/installations/1",
    permissions: {},
    suspended: false,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
  data.github.repositories = [
    repository("repo-a"),
    repository("repo-b", { profile: profile("repo-b", { isPrimary: false }) }),
  ];
  data.onboarding.selectedGithubRepositoryId = "repo-a";
  return withHealth(data);
}

/** The step inside the state the page client keeps: selection and skill results land in data. */
function Harness() {
  const [data, setData] = useState(initialData);
  return (
    <RepositoryAnalysisStep
      data={data}
      isSaving={false}
      onCompleteStep={async () => true}
      onDataChange={(update) =>
        setData((current) => withHealth(typeof update === "function" ? update(current) : update))
      }
      onRefresh={async () => true}
      onRepositoryOnboardingChange={(repositoryId: string, onboarding: RepositoryOnboardingState) =>
        setData((current) =>
          withHealth({
            ...current,
            github: {
              ...current.github,
              repositories: mergeRepositoryOnboardingState(
                current.github.repositories,
                repositoryId,
                onboarding,
              ),
            },
          }),
        )
      }
      onRepositorySetupMessage={() => undefined}
      onSelectGithubRepository={async (selected: WorkspaceGitHubRepository) => {
        setData((current) =>
          withHealth({
            ...current,
            onboarding: { ...current.onboarding, selectedGithubRepositoryId: selected.id },
          }),
        );
        return true;
      }}
      onSelectStep={() => undefined}
    />
  );
}

describe("RepositoryAnalysisStep", () => {
  it("lists the active repositories again when the selected one was archived", () => {
    const data = initialData();
    data.github.repositories = [
      { ...data.github.repositories[0]!, isArchived: true },
      data.github.repositories[1]!,
    ];
    render(
      <RepositoryAnalysisStep
        data={withHealth(data)}
        isSaving={false}
        onCompleteStep={async () => true}
        onDataChange={() => undefined}
        onRefresh={async () => true}
        onRepositoryOnboardingChange={() => undefined}
        onRepositorySetupMessage={() => undefined}
        onSelectGithubRepository={async () => true}
        onSelectStep={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "Use acme/repo-b" })).toBeEnabled();
    expect(screen.queryByText("acme/repo-a")).not.toBeInTheDocument();
    expect(screen.getAllByText("Choose a repository first.")).toHaveLength(2);
  });

  it("doesn't carry a finished Mark ready confirmation over to the next repository", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        onboarding: {
          ...repository("repo-a").onboarding,
          installedSkillHash: "hash",
          installedSkillVersion: 1,
          status: "ready",
        },
      }),
    );
    const user = userEvent.setup();
    render(
      <OverlayProvider>
        <Harness />
      </OverlayProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Skills already installed? Mark ready" }));
    expect(
      await screen.findByRole("alertdialog", { name: "Mark acme/repo-a ready?" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Mark ready" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Change" }));
    await user.click(screen.getByRole("button", { name: "Use acme/repo-b" }));
    await user.click(await screen.findByRole("button", { name: "Change repository" }));

    await screen.findByRole("button", { name: "Skills already installed? Mark ready" });
    expect(screen.getByRole("link", { name: "acme/repo-b" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
