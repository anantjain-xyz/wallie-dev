// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { verificationData } from "@/features/onboarding/fixtures";
import { applySandboxSettingsToData } from "@/features/settings/settings-data-updates";

import type { SettingsPageData } from "./data";
import { VerifySetupSection } from "./verify-setup-section";

const mock = vi.hoisted(() => ({
  useFactory: vi.fn(),
  capability: vi.fn<(props: unknown) => null>(() => null),
}));

vi.mock("./factory-settings", () => ({
  FactorySettingsHandoff: ({ href, children }: { href?: string; children: ReactNode }) =>
    href ? <a href={href}>{children}</a> : <p>Default factory unavailable</p>,
  useFactorySettings: mock.useFactory,
}));
vi.mock("./sandbox-capability-section", () => ({ SandboxCapabilitySection: mock.capability }));
vi.mock("@/features/onboarding/runtime-readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/onboarding/runtime-readiness")>()),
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
        template: null,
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
  ["Factory draft sandbox check", "draft"],
  ["Published factory sandbox check", "revision"],
])("keeps workspace readiness separate from %s", (heading, kind) => {
  mock.useFactory.mockReturnValue({
    phase: "ready",
    snapshot: {
      repositoryId: "repo-a",
      sandboxProvider: "e2b",
      ...(kind === "draft" ? { draft: { id: "definition" } } : { published: { id: "definition" } }),
    },
  });
  render(
    <VerifySetupSection
      data={data}
      defaultFactoryId="default-factory"
      setData={vi.fn()}
      setFlashMessage={vi.fn()}
    />,
  );
  // From `sm` up the section always shows its checks; jsdom has no media queries, so open it.
  document.querySelector<HTMLDetailsElement>("details[data-settings-disclosure]")!.open = true;

  expect(screen.getByRole("heading", { name: "Workspace readiness" })).toBeVisible();
  expect(screen.getByText(/needs? attention/u)).toHaveTextContent("2 need attention");
  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  expect(screen.getByText(/fixture-org\/demo · E2B/u)).toBeVisible();
  // The same table and statuses as onboarding's Verify step, every check in one list.
  const table = screen.getByRole("table", { name: "Workspace readiness checks" });
  const checkRow = (name: string) => within(table).getByRole("rowheader", { name }).closest("tr")!;
  expect(checkRow("GitHub")).toHaveAttribute("data-status", "done");
  expect(within(checkRow("GitHub")).getByText("Done")).toBeVisible();
  expect(within(checkRow("GitHub")).queryByRole("link")).toBeNull();
  const linear = checkRow("Linear (optional)");
  expect(linear).toHaveAttribute("data-status", "needs-action");
  expect(within(linear).getByText("Set an API key.")).toBeVisible();
  expect(within(linear).getByRole("link", { name: "Open Linear settings" })).toHaveAttribute(
    "href",
    "#linear",
  );
  const sandbox = checkRow("Sandbox check");
  expect(sandbox).toHaveAttribute("data-status", "waiting");
  expect(within(sandbox).getByText("Waiting on Linear (optional)")).toBeVisible();
  // The viewer's own provider check moved to Settings; workspace readiness only points there.
  expect(screen.queryByText("Provider credentials")).toBeNull();
  expect(screen.queryByRole("link", { name: "Manage my provider access" })).toBeNull();
  expect(screen.getByRole("link", { name: "Settings → Provider access" })).toHaveAttribute(
    "href",
    "/w/fixture-workspace/settings?provider=cursor#provider-access",
  );
  expect(screen.getByRole("link", { name: "Open Factory sandbox check" })).toHaveAttribute(
    "href",
    `/w/fixture-workspace/definition?factory=default-factory&${kind}=definition&capabilityRepository=repo-a#capability-check`,
  );
  expect(mock.capability).not.toHaveBeenCalled();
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
      preferredRepositoryId: "repo-a",
      sandboxConnected: enabled,
    });
  },
);

it("does not fall back to a workspace mutation when the definition status cannot be loaded", () => {
  mock.useFactory.mockReturnValue({ phase: "error", snapshot: null });
  render(<VerifySetupSection data={data} setData={vi.fn()} setFlashMessage={vi.fn()} />);

  expect(screen.getByRole("link", { name: "Reload factory configuration" })).toHaveAttribute(
    "href",
    "#factory-configuration",
  );
  expect(mock.capability).not.toHaveBeenCalled();
});

it("shows readiness without fix actions to members", () => {
  mock.useFactory.mockReturnValue(undefined);
  const member: SettingsPageData = {
    ...data,
    canManage: false,
    currentMember: { ...data.currentMember, role: "member" },
  };
  render(<VerifySetupSection data={member} setData={vi.fn()} setFlashMessage={vi.fn()} />);

  const table = screen.getByRole("table", { name: "Workspace readiness checks" });
  expect(within(table).getAllByRole("row")).toHaveLength(4);
  expect(within(table).queryByRole("link")).toBeNull();
  expect(within(table).getAllByText("Needs action")).toHaveLength(1);
});
