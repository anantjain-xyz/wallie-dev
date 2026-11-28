// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { Profiler, useLayoutEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import type { SettingsPageData } from "@/features/settings/data";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";

const renders = vi.hoisted(() => ({ github: 0, runtime: 0, vercel: 0 }));

vi.mock("@/features/settings/agent-config-section", () => ({
  AgentConfigSection: ({ extraContent }: { extraContent: ReactNode }) => {
    renders.runtime += 1;
    return extraContent;
  },
}));
vi.mock("@/features/settings/factory-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/settings/factory-settings")>()),
  FactorySettingsForm: ({ children }: { children: (revision: object) => ReactNode }) =>
    children({}),
}));
vi.mock("@/features/settings/factory-sandbox-provider-settings", () => ({
  FactorySandboxProviderSettings: ({ settings }: { settings: SandboxSettingsResponse }) => (
    <output>
      Sandbox {settings.activeProvider === "e2b" ? "E2B" : "Vercel Sandbox"}{" "}
      {settings.connections[settings.activeProvider]?.status === "connected" ? "ready" : "blocked"}
    </output>
  ),
}));
vi.mock("@/features/settings/execution-policy-section", () => ({
  ExecutionPolicySection: () => null,
}));

vi.mock("@/features/settings/github-install-section", () => ({
  GitHubInstallSection: ({
    github,
    onGithubChange,
  }: {
    github: { installation: { targetName: string } | null };
    onGithubChange: (github: { installation: { targetName: string } | null }) => void;
  }) => {
    renders.github += 1;
    return (
      <button
        onClick={() => onGithubChange({ installation: { targetName: "updated" } })}
        type="button"
      >
        GitHub {github.installation?.targetName ?? "missing"}
      </button>
    );
  },
}));

vi.mock("@/features/settings/linear-configuration-section", () => ({
  LinearConfigurationSection: ({ stages }: { stages: Array<{ slug: string }> }) => (
    <output>Linear stages {stages.map((stage) => stage.slug).join(", ")}</output>
  ),
}));

vi.mock("@/features/settings/repository-analysis-section", () => ({
  RepositoryAnalysisSection: ({ data }: { data: SettingsPageData }) => (
    <output>Repository GitHub {data.github.installation?.targetName ?? "missing"}</output>
  ),
}));

vi.mock("@/features/settings/sandbox-provider-section", () => ({
  SandboxProviderSection: ({
    onSettingsChange,
    settings,
    workspaceId,
  }: {
    onSettingsChange: (settings: SandboxSettingsResponse) => void;
    settings: SandboxSettingsResponse;
    workspaceId: string;
  }) => {
    renders.vercel += 1;
    return (
      <button
        onClick={() =>
          onSettingsChange({
            activeProvider: "e2b",
            connections: {
              daytona: null,
              e2b: {
                apiKeyPreview: "e2b_…1234",
                connectionRevision: "revision-e2b",
                lastValidatedAt: "2026-07-22T00:00:00.000Z",
                lastValidationError: null,
                status: "connected",
                updatedAt: "2026-07-22T00:00:00.000Z",
                workspaceId,
              },
              vercel: settings.connections.vercel && {
                ...settings.connections.vercel,
                projectId: "updated",
              },
            },
            enabledProviders: ["vercel", "e2b", "daytona"],
            revision: 2,
            updatedAt: "2026-07-22T00:00:00.000Z",
          })
        }
        type="button"
      >
        Vercel {settings.connections.vercel?.projectId ?? "missing"}
      </button>
    );
  },
}));

vi.mock("@/features/settings/verify-setup-section", () => ({
  VerifySetupSection: ({ data }: { data: SettingsPageData }) => {
    const { providerLabel, connectionRevision } = data.setupHealth.sandboxConnection;
    return (
      <output>
        Verify {providerLabel} {connectionRevision}
      </output>
    );
  },
}));

import { VerifySetupIsland } from "@/features/settings/islands/advanced-islands";
import {
  GithubIntegrationIsland,
  LinearIntegrationIsland,
  RepositoryIntegrationIsland,
  RuntimeIntegrationIsland,
  VercelIntegrationIsland,
} from "@/features/settings/islands/integration-islands";
import {
  dispatchSettingsDataChanged,
  SETTINGS_PIPELINE_CHANGED,
} from "@/features/settings/settings-island-events";

function data(workspaceId = "workspace-1"): SettingsPageData {
  const onboarding = onboardingData({ workspace: { id: workspaceId } });
  const { sandboxSettings } = onboarding;
  const preview = sandboxSettings.connections.vercel;
  sandboxSettings.connections.vercel = preview && {
    ...preview,
    projectId: "initial",
    status: "error",
  };
  return {
    ...onboarding,
    setupHealth: {
      ...onboarding.setupHealth,
      sandboxConnection: deriveActiveSandboxConnectionHealth(sandboxSettings),
    },
    latestSandboxCapabilityCheck: null,
    rateLimits: [],
    usage: {
      totalInputTokens: null,
      totalOutputTokens: null,
      totalCostUsd: null,
      totalRuns: 0,
      tokensUnavailable: false,
      costUnavailable: false,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    },
    workspace: { ...onboarding.workspace, avatarPath: null, avatarUrl: null },
    workspaceInvitations: [],
  };
}

describe("Settings client-island isolation", () => {
  it("replays GitHub changes when a suspended repository island mounts later", () => {
    const initialData = data();
    dispatchSettingsDataChanged(initialData.workspace.id, (current) => ({
      ...current,
      github: {
        ...current.github,
        installation: {
          targetName: "updated",
        } as SettingsPageData["github"]["installation"],
      },
    }));

    render(<RepositoryIntegrationIsland initialData={initialData} />);

    expect(screen.getByText("Repository GitHub updated")).not.toBeNull();
  });

  it("refreshes Linear stage options when the pipeline island saves", () => {
    const initialData = {
      ...data(),
      linearRouting: {},
      pipeline: {
        id: "pipeline-1",
        isDefault: true,
        name: "Default",
        operatingRulesMd: "",
        stages: [{ slug: "plan" }],
      },
    } as unknown as SettingsPageData;

    render(<LinearIntegrationIsland initialData={initialData} />);
    expect(screen.getByText("Linear stages plan")).not.toBeNull();

    fireEvent(
      window,
      new CustomEvent(SETTINGS_PIPELINE_CHANGED, {
        detail: {
          ...initialData.pipeline,
          stages: [{ slug: "design" }, { slug: "build" }],
        },
      }),
    );

    expect(screen.getByText("Linear stages design, build")).not.toBeNull();
  });

  it("applies a sandbox update published between runtime render and subscription", () => {
    const initialData = data("workspace-mount-race");

    function SaveBeforeRuntimeEffect() {
      useLayoutEffect(() => {
        screen.getByRole("button", { name: "Vercel initial" }).click();
      }, []);
      return null;
    }

    render(
      <>
        <VercelIntegrationIsland initialData={initialData} />
        <RuntimeIntegrationIsland initialData={initialData} />
        <SaveBeforeRuntimeEffect />
      </>,
    );

    expect(screen.getByRole("button", { name: "Vercel updated" })).not.toBeNull();
    expect(screen.getByText("Sandbox E2B ready")).not.toBeNull();
  });

  it("ignores a live sandbox save from a different workspace", () => {
    render(
      <>
        <VercelIntegrationIsland initialData={data("workspace-saving")} />
        <RuntimeIntegrationIsland initialData={data("workspace-viewing")} />
        <VerifySetupIsland initialData={data("workspace-viewing")} />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Vercel initial" }));
    expect(screen.getByRole("button", { name: "Vercel updated" })).not.toBeNull();
    expect(screen.getByText("Sandbox Vercel Sandbox blocked")).not.toBeNull();
    expect(screen.getByText("Verify Vercel Sandbox revision-vercel-1")).not.toBeNull();
  });

  it("does not rerender a sibling integration when local section state changes", () => {
    renders.github = 0;
    renders.runtime = 0;
    renders.vercel = 0;
    const initialData = data();
    const profilerCommits = { github: 0, runtime: 0, vercel: 0 };

    render(
      <>
        <Profiler id="github" onRender={() => (profilerCommits.github += 1)}>
          <GithubIntegrationIsland
            canManage
            github={initialData.github}
            githubStatus={null}
            workspaceId={initialData.workspace.id}
          />
        </Profiler>
        <Profiler id="vercel" onRender={() => (profilerCommits.vercel += 1)}>
          <VercelIntegrationIsland initialData={initialData} />
        </Profiler>
        <Profiler id="runtime" onRender={() => (profilerCommits.runtime += 1)}>
          <RuntimeIntegrationIsland initialData={initialData} />
        </Profiler>
        <VerifySetupIsland initialData={initialData} />
      </>,
    );

    expect(renders).toEqual({ github: 1, runtime: 1, vercel: 1 });
    expect(profilerCommits).toEqual({ github: 1, runtime: 1, vercel: 1 });
    expect(screen.getByText("Sandbox Vercel Sandbox blocked")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "GitHub missing" }));
    expect(screen.getByRole("button", { name: "GitHub updated" })).not.toBeNull();
    expect(renders).toEqual({ github: 2, runtime: 1, vercel: 1 });
    expect(profilerCommits).toEqual({ github: 2, runtime: 1, vercel: 1 });

    fireEvent.click(screen.getByRole("button", { name: "Vercel initial" }));
    expect(screen.getByRole("button", { name: "Vercel updated" })).not.toBeNull();
    expect(screen.getByText("Sandbox E2B ready")).not.toBeNull();
    expect(screen.getByText("Verify E2B revision-e2b")).not.toBeNull();
    expect(renders).toEqual({ github: 2, runtime: 2, vercel: 2 });
    expect(profilerCommits).toEqual({ github: 2, runtime: 2, vercel: 2 });
  });
});
