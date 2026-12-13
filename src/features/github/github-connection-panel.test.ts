import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  GitHubConnectionPanel,
  mergeRefreshedRepositories,
  primaryProfileForRepositories,
} from "@/features/github/github-connection-panel";
import type { WorkspaceGitHubData } from "@/features/github/data";
import type { WorkspaceGitHubRepository } from "@/features/github/data";
import { mergeRepositoryOnboardingState } from "@/features/repositories/repository-setup-controls";
import type { RepositoryOnboardingState } from "@/lib/repo-onboarding/contracts";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

function profile(repositoryId: string): RepositoryProfileState {
  return {
    buildCommand: null,
    createdAt: null,
    envKeySuggestions: [],
    frameworkHints: [],
    githubRepositoryId: repositoryId,
    id: "profile-1",
    inferenceConfidence: "high",
    inferenceSources: [],
    installCommand: "pnpm install",
    isPrimary: true,
    languageHints: ["TypeScript"],
    packageManager: "pnpm",
    setupNotes: "",
    testCommand: "pnpm test",
    updatedAt: null,
    workspaceId: WORKSPACE_ID,
  };
}

function repository(id: string, profileState: RepositoryProfileState | null) {
  return {
    defaultBranch: "main",
    defaultProgrammingLanguage: "TypeScript",
    description: null,
    fullName: `acme/${id}`,
    htmlUrl: `https://github.com/acme/${id}`,
    id,
    isArchived: false,
    isPrivate: true,
    name: id,
    onboarding: {
      conflictReport: [],
      githubRepositoryId: id,
      installedSkillHash: null,
      installedSkillVersion: null,
      lastError: null,
      setupBranchName: null,
      setupPrNumber: null,
      setupPrUrl: null,
      status: "not_set_up" as const,
      updatedAt: null,
    },
    profile: profileState,
    repoId: 100,
  } satisfies WorkspaceGitHubRepository;
}

function readyOnboarding(repositoryId: string): RepositoryOnboardingState {
  return {
    conflictReport: [],
    githubRepositoryId: repositoryId,
    installedSkillHash: "hash-1",
    installedSkillVersion: 2,
    lastError: null,
    setupBranchName: null,
    setupPrNumber: null,
    setupPrUrl: null,
    status: "ready",
    updatedAt: "2026-05-17T00:00:00.000Z",
  };
}

describe("primaryProfileForRepositories", () => {
  it("keeps the legacy profile when the refreshed repositories still include it", () => {
    const primary = profile("repo-1");

    expect(
      primaryProfileForRepositories({ primaryProfile: primary }, [
        repository("repo-1", primary),
        repository("repo-2", null),
      ]),
    ).toBe(primary);
  });

  it("clears the legacy profile when refresh drops the selected repository", () => {
    expect(
      primaryProfileForRepositories({ primaryProfile: profile("repo-1") }, [
        repository("repo-2", null),
      ]),
    ).toBeNull();
  });
});

describe("mergeRefreshedRepositories", () => {
  it("preserves the latest onboarding and profile state when refresh returns repository summaries", () => {
    const primary = profile("repo-1");
    const current = {
      ...repository("repo-1", primary),
      onboarding: readyOnboarding("repo-1"),
    };
    const refreshed = {
      ...repository("repo-1", null),
      defaultBranch: "trunk",
      fullName: "acme/repo-1-renamed",
    };

    const [next] = mergeRefreshedRepositories([refreshed], [current]);

    expect(next.fullName).toBe("acme/repo-1-renamed");
    expect(next.defaultBranch).toBe("trunk");
    expect(next.onboarding).toBe(current.onboarding);
    expect(next.profile).toBe(primary);
  });
});

describe("mergeRepositoryOnboardingState", () => {
  it("patches setup state without dropping repositories added by a newer refresh", () => {
    const repo1 = repository("repo-1", null);
    const repo2 = repository("repo-2", null);
    const nextOnboarding = readyOnboarding("repo-1");

    const nextRepositories = mergeRepositoryOnboardingState(
      [repo1, repo2],
      "repo-1",
      nextOnboarding,
    );

    expect(nextRepositories).toHaveLength(2);
    expect(nextRepositories[0]?.onboarding).toBe(nextOnboarding);
    expect(nextRepositories[1]).toBe(repo2);
  });
});

describe("GitHubConnectionPanel", () => {
  it("renders connection controls without synced repository rows", () => {
    const repo1 = repository("repo-1", null);
    const repo2 = {
      ...repository("repo-2", profile("repo-2")),
      onboarding: {
        ...readyOnboarding("repo-2"),
        setupPrUrl: "https://github.com/acme/repo-2/pull/12",
      },
    } satisfies WorkspaceGitHubRepository;
    const github = {
      installation: {
        appId: 123,
        id: "installation-1",
        installationId: 456,
        installationUrl: "https://github.com/settings/installations/456",
        permissions: {},
        suspended: false,
        targetName: "acme",
        targetType: "Organization",
        updatedAt: "2026-05-16T18:00:00.000Z",
      },
      missingAppKeys: [],
      missingWebhookKeys: [],
      primaryProfile: null,
      repositories: [repo1, repo2],
    } satisfies WorkspaceGitHubData;

    const markup = renderToStaticMarkup(
      React.createElement(GitHubConnectionPanel, {
        canManage: true,
        github,
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(markup).toContain("Refresh repositories");
    expect(markup).toContain("Manage on GitHub");
    expect(markup).not.toContain("acme/repo-1");
    expect(markup).not.toContain("acme/repo-2");
    expect(markup).not.toContain(">Select</button>");
    expect(markup).not.toContain("Prepare Wallie skills");
    expect(markup).not.toContain("Confirm manual installation");
    expect(markup).not.toContain("Review setup pull request");
    expect(markup).not.toContain("Primary");
    expect(markup).not.toContain("Setup PR open");
  });

  it("renders the server-provided disconnect form beside the installation actions", () => {
    const markup = renderToStaticMarkup(
      React.createElement(GitHubConnectionPanel, {
        canManage: true,
        disconnectForm: React.createElement("form", { "data-disconnect": "slot" }),
        github: {
          installation: {
            appId: 123,
            id: "installation-1",
            installationId: 456,
            installationUrl: "https://github.com/settings/installations/456",
            permissions: {},
            suspended: false,
            targetName: "acme",
            targetType: "Organization",
            updatedAt: "2026-05-16T18:00:00.000Z",
          },
          missingAppKeys: [],
          missingWebhookKeys: [],
          primaryProfile: null,
          repositories: [],
        },
        source: "settings",
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(markup).toMatch(/>Manage on GitHub<\/a><form data-disconnect="slot"><\/form><\/div>/);
  });

  it.each(["settings", "onboarding"] as const)(
    "renders the server-provided link picker under Install only while nothing is linked (%s)",
    (source) => {
      const linkExistingForm = React.createElement("details", { "data-link": "slot" });
      const github = {
        installation: null,
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: null,
        repositories: [],
      };
      const unlinked = renderToStaticMarkup(
        React.createElement(GitHubConnectionPanel, {
          canManage: true,
          github,
          linkExistingForm,
          source,
          workspaceId: WORKSPACE_ID,
        }),
      );
      expect(unlinked).toMatch(/>Install GitHub App<\/button>.*<\/div><details data-link="slot">/);

      const linked = renderToStaticMarkup(
        React.createElement(GitHubConnectionPanel, {
          canManage: true,
          github: {
            ...github,
            installation: {
              appId: 123,
              id: "installation-1",
              installationId: 456,
              installationUrl: "https://github.com/settings/installations/456",
              permissions: {},
              suspended: false,
              targetName: "acme",
              targetType: "Organization",
              updatedAt: "2026-05-16T18:00:00.000Z",
            },
          },
          linkExistingForm,
          source,
          workspaceId: WORKSPACE_ID,
        }),
      );
      expect(linked).not.toContain("data-link");
    },
  );

  it("explains the blocked state for self-hosters when GitHub App env vars are unset", () => {
    const github = {
      installation: null,
      missingAppKeys: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"],
      missingWebhookKeys: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET"],
      primaryProfile: null,
      repositories: [],
    } satisfies WorkspaceGitHubData;

    const markup = renderToStaticMarkup(
      React.createElement(GitHubConnectionPanel, {
        canManage: true,
        github,
        source: "onboarding",
        workspaceId: WORKSPACE_ID,
      }),
    );

    // Human-readable explanation instead of a bare error box.
    expect(markup).toContain("Wallie needs a GitHub App to read your repositories");
    // Direct link to the GitHub App section of the self-hosting guide.
    expect(markup).toContain("docs/deployment/self-hosting.md#5-create-the-production-github-app");
    expect(markup).toContain("GitHub App setup guide");
    // Disabled affordances are explained rather than left dead.
    expect(markup).toContain("the install button turns on");
    expect(markup).toContain("cannot finish this step or continue");
    expect(markup).toContain("Install GitHub App");
    expect(markup).toContain("disabled");
    // The precise missing-env-var detail is still surfaced.
    expect(markup).toContain("GITHUB_WEBHOOK_SECRET");
  });

  it("shows separate install and delivery blockers before technical details in settings", () => {
    const github = {
      installation: null,
      missingAppKeys: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"],
      missingWebhookKeys: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET"],
      primaryProfile: null,
      repositories: [],
    } satisfies WorkspaceGitHubData;

    const markup = renderToStaticMarkup(
      React.createElement(GitHubConnectionPanel, {
        canManage: true,
        github,
        source: "settings",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(markup.replaceAll(/<!--.*?-->/gu, "")).toContain(
      "This Wallie deployment needs a GitHub App.",
    );
    expect(markup).toContain("Automatic GitHub updates are off.");
    expect(markup).toMatch(/<details>.*GITHUB_WEBHOOK_SECRET.*<\/details>/u);
    expect(markup).not.toContain("cannot finish this step or continue");
  });
});
