// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { verificationData } from "@/features/onboarding/fixtures";
import { applySandboxSettingsToData } from "@/features/settings/settings-data-updates";

import type { SettingsPageData } from "./data";
import { VerifySetupSection } from "./verify-setup-section";

const mock = vi.hoisted(() => ({
  useFactory: vi.fn(),
  capability: vi.fn<(props: unknown) => null>(() => null),
}));

vi.mock("./factory-settings", () => ({ useFactorySettings: mock.useFactory }));
vi.mock("./sandbox-capability-section", () => ({ SandboxCapabilitySection: mock.capability }));
vi.mock("@/features/onboarding/runtime-readiness", () => ({
  buildVerifyChecklist: () => [
    {
      id: "github",
      label: "GitHub connected",
      detail: "Connected to fixture-org.",
      passed: true,
      step: "github",
    },
    {
      id: "linear",
      label: "Linear configured",
      detail: "Set an API key.",
      passed: false,
      step: "linear",
    },
    {
      id: "sandbox",
      label: "Sandbox capability check",
      detail: "Workspace check is stale.",
      passed: false,
      step: "verify",
      statusLabel: "Stale",
    },
    {
      id: "provider-credentials",
      label: "Provider credentials",
      detail: "Connect the provider used by the default runtime.",
      passed: false,
      step: "runtime",
    },
  ],
}));

const onboarding = verificationData();
onboarding.github.repositories[0].fullName = "fixture-org/demo";
const data = applySandboxSettingsToData(
  {
    ...onboarding,
    agentConfig: { agent_provider: "cursor" },
    latestSandboxCapabilityCheck: null,
    rateLimits: [],
    usage: {
      totalCostUsd: null,
      totalInputTokens: null,
      totalOutputTokens: null,
      totalRuns: 0,
      tokensUnavailable: false,
      costUnavailable: false,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    },
    workspace: {
      ...onboarding.workspace,
      slug: "fixture-workspace",
      avatarPath: null,
      avatarUrl: null,
    },
    workspaceInvitations: [],
  } satisfies SettingsPageData,
  {
    ...onboarding.sandboxSettings,
    enabledProviders: ["e2b"],
    connections: {
      ...onboarding.sandboxSettings.connections,
      e2b: {
        apiKeyPreview: null,
        connectionRevision: "revision-e2b",
        lastValidatedAt: null,
        lastValidationError: null,
        status: "connected",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: onboarding.workspace.id,
      },
    },
  },
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each([
  ["Factory draft capability", "draft"],
  ["Published factory capability", "revision"],
])("keeps workspace readiness separate from %s", (heading, kind) => {
  mock.useFactory.mockReturnValue({
    phase: "ready",
    snapshot: {
      repositoryId: "repo-a",
      sandboxProvider: "e2b",
      ...(kind === "draft" ? { draft: { id: "definition" } } : { published: { id: "definition" } }),
    },
  });
  render(<VerifySetupSection data={data} setData={vi.fn()} setFlashMessage={vi.fn()} />);

  expect(screen.getByRole("heading", { name: "Workspace readiness" })).toBeVisible();
  expect(screen.getByText("Workspace sandbox capability")).toBeVisible();
  expect(screen.getByText("Passing checks (1)")).toBeVisible();
  expect(screen.getByText("GitHub connected")).not.toBeVisible();
  expect(screen.getByText("Stale")).toBeVisible();
  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  expect(screen.getByText(/fixture-org\/demo · E2B/u)).toBeVisible();
  expect(screen.getByText("Linear API key and session routing")).toBeVisible();
  expect(screen.getByRole("link", { name: "Open Factory connector resources" })).toHaveAttribute(
    "href",
    "#connector-resources",
  );
  expect(screen.getByRole("link", { name: "Open provider access" })).toHaveAttribute(
    "href",
    "/w/fixture-workspace/settings?category=personal&provider=cursor#provider-access",
  );
  expect(mock.capability.mock.calls[0]?.[0]).toMatchObject({
    definitionTarget: { id: "definition", kind, repositoryId: "repo-a" },
    onCheckChange: undefined,
    sandboxConnected: true,
  });
});

it.each([
  ["owner", true],
  ["owner", false],
  ["member", true],
] as const)(
  "uses canonical workspace Verify readiness for %s with Vercel enabled=%s",
  (role, enabled) => {
    mock.useFactory.mockReturnValue(undefined);
    const canManage = role === "owner";
    const current = applySandboxSettingsToData(
      { ...data, canManage, currentMember: { ...data.currentMember, role } },
      { ...data.sandboxSettings, enabledProviders: enabled ? ["e2b", "vercel"] : ["e2b"] },
    );

    render(<VerifySetupSection data={current} setData={vi.fn()} setFlashMessage={vi.fn()} />);

    expect(mock.capability.mock.calls[0]?.[0]).toMatchObject({
      canManage,
      definitionTarget: undefined,
      preferredRepositoryId: "repo-a",
      sandboxConnected: enabled,
    });
  },
);
