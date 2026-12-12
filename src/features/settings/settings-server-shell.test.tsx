import { createElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/settings/settings-category-nav", () => ({
  SettingsCategoryNav: () => <p>Category navigation island</p>,
  settingsCategorySubmenu: () => [],
}));
vi.mock("@/features/settings/islands/factory-management-navigation", () => ({
  FactoryManagementNavigation: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/features/settings/islands/integration-islands", () => ({
  GithubIntegrationIsland: () => <p>GitHub integration island</p>,
  LinearIntegrationIsland: () => <p>Linear integration island</p>,
  RepositoryIntegrationIsland: () => <p>Repository integration island</p>,
  RuntimeIntegrationIsland: () => <p>Runtime integration island</p>,
  VercelIntegrationIsland: () => <p>Sandbox integration island</p>,
  WorkspaceSecretsIntegrationIsland: () => <p>Workspace secrets island</p>,
}));
vi.mock("@/features/settings/default-pipeline-handoff", () => ({
  DefaultPipelineHandoff: () => <p>Default pipeline handoff</p>,
  DefaultDeliveryPolicy: () => <p>Delivery policy island</p>,
}));
vi.mock("@/features/settings/islands/advanced-islands", () => ({
  MaintenanceIsland: () => <p>Maintenance island</p>,
  VerifySetupIsland: () => <p>Verify setup island</p>,
}));
vi.mock("@/features/settings/islands/workspace-islands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/settings/islands/workspace-islands")>()),
  DangerActionsIsland: () => <p>Danger zone island</p>,
  WorkspaceIdentityIsland: () => <p>Workspace identity island</p>,
}));
vi.mock("@/features/settings/workspace-members-section", () => ({
  WorkspaceMembersSection: () => <p>Workspace members island</p>,
}));
vi.mock("@/features/settings/workspace-profile-section", () => ({
  WorkspaceProfileSection: () => <button>Edit profile</button>,
}));
vi.mock("@/features/settings/workspace-settings-load-error", () => ({
  WorkspaceSettingsLoadError: ({ label }: { label: string }) => (
    <p role="alert">Could not load {label}.</p>
  ),
}));

import {
  DEFAULT_SETTINGS_CATEGORY,
  parseSettingsCategory,
  type SettingsCategory,
} from "@/features/settings/settings-categories";
import {
  SettingsServerShell,
  SettingsSectionError,
  SettingsSectionFallback,
} from "@/features/settings/settings-server-shell";
import type { SettingsSetupData, WorkspaceUsageData } from "@/features/settings/data";

async function renderStream(element: ReactElement) {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}

const workspaceUsage: WorkspaceUsageData = {
  totalCostUsd: 1.25,
  totalInputTokens: 2_000,
  totalOutputTokens: 1_000,
  totalRuns: 3,
  tokensUnavailable: false,
  costUnavailable: false,
  hasEstimatedTokens: false,
  hasEstimatedCost: false,
};

function settingsCategory(
  category: SettingsCategory,
  canManage = true,
  overrides?: Partial<ComponentProps<typeof SettingsServerShell>>,
) {
  return createElement(SettingsServerShell, {
    category,
    initialData: {
      canManage,
      currentMember: { id: "member-1", role: canManage ? "owner" : "member" },
      github: null,
      workspace: { id: "workspace-1", name: "Acme", slug: "acme" },
    } as never,
    searchState: { githubStatus: null },
    setupData: Promise.resolve({
      agentConfig: { agent_provider: "codex" },
      workspaceMembers: [],
    } as never),
    usage: Promise.resolve(workspaceUsage),
    workspaceInvitations: Promise.resolve({ asOf: 0, invitations: [] }),
    workspaceProfile: Promise.resolve({ avatarUrl: null, fullName: "Alex" }),
    ...overrides,
  });
}

function renderSettingsCategory(category: SettingsCategory, canManage = true) {
  return renderStream(settingsCategory(category, canManage));
}

function rejected(label: string) {
  const promise = Promise.reject(new Error(label));
  void promise.catch(() => undefined);
  return promise;
}

describe("Settings server shell", () => {
  it("selects exactly one supported category and falls back safely", () => {
    expect(parseSettingsCategory("integrations")).toBe("integrations");
    expect(parseSettingsCategory(["workspace", "advanced"])).toBe("workspace");
    expect(parseSettingsCategory("pipeline")).toBe(DEFAULT_SETTINGS_CATEGORY);
    expect(parseSettingsCategory("unknown")).toBe(DEFAULT_SETTINGS_CATEGORY);
    expect(parseSettingsCategory(undefined)).toBe(DEFAULT_SETTINGS_CATEGORY);
  });

  it("renders only the integrations category islands, including pipeline", async () => {
    const html = await renderSettingsCategory("integrations");

    expect(html).toContain("GitHub integration island");
    expect(html).toContain("Repository integration island");
    expect(html).toContain("Default pipeline handoff");
    expect(html).toContain("Delivery policy island");
    expect(html).toContain("Linear integration island");
    expect(html).toContain("Sandbox integration island");
    expect(html).toContain("Runtime integration island");
    expect(html).toContain("Verify setup island");
    expect(html).toContain("Workspace secrets island");
    expect(html).not.toContain("Workspace identity island");
  });

  it("puts every integrations outline section directly in the category list", async () => {
    const html = await renderStream(settingsCategory("integrations", true));
    const markup = html.replaceAll(/<!--.*?-->/gu, "");

    expect(markup).not.toContain("Workspace connections");
    // Factory connectors moved to Factory → Connectors.
    expect(markup).not.toContain('id="connector-resources"');
    expect(markup.indexOf("GitHub integration island")).toBeLessThan(
      markup.indexOf("Repository integration island"),
    );
  });

  it("renders only workspace, members, and danger-zone islands for workspace", async () => {
    const html = await renderSettingsCategory("workspace");

    expect(html).toContain("Workspace identity island");
    expect(html).toContain("Workspace members island");
    expect(html).toContain("Danger zone island");
    expect(html).not.toContain("GitHub integration island");
    expect(html).not.toContain("Verify setup island");
  });

  it.each([
    ["invitations", "workspaceInvitations", ["Workspace members island", "Danger zone island"]],
    ["active members", "setupData", ["No pending invitations", "Danger zone island"]],
  ] as const)(
    "isolates failure of %s from the other workspace reads",
    async (label, key, healthy) => {
      const html = await renderStream(
        settingsCategory("workspace", true, { [key]: rejected(label) }),
      );
      expect(html).toContain('id="members"');
      expect(html).toContain(">Members<");
      expect(html.replaceAll(/<!--.*?-->/g, "")).toContain(`Could not load ${label}.`);
      for (const text of healthy) expect(html).toContain(text);
      if (key === "workspaceInvitations") expect(html).not.toContain("No pending invitations");
    },
  );

  it("keeps personal connections usable if the profile read fails", async () => {
    const html = await renderStream(
      settingsCategory("personal", false, {
        personalConnections: <p>Personal connected clients</p>,
        workspaceProfile: rejected("your profile"),
      }),
    );

    expect(html).toContain('id="profile"');
    expect(html.replaceAll(/<!--.*?-->/g, "")).toContain("Could not load your profile.");
    expect(html).toContain("Personal connected clients");
    expect(html).not.toContain("Workspace members island");
  });

  it("keeps the Members heading and anchor while the subsections load", async () => {
    const setup = Promise.withResolvers<SettingsSetupData>();
    const stream = await renderToReadableStream(
      settingsCategory("workspace", true, { setupData: setup.promise }),
    );
    const reader = stream.getReader();
    try {
      // React holds the rest of the shell until the pending data settles, so only
      // the first chunk is readable here, and it may end mid-character.
      const chunk = await reader.read();
      const html = new TextDecoder().decode(chunk.value, { stream: true });
      expect(html).toContain('id="members"');
      expect(html).toContain(">Members<");
      expect(html.replaceAll(/<!--.*?-->/g, "")).toContain("Loading active members");
    } finally {
      setup.resolve(await settingsCategory("workspace").props.setupData);
      try {
        while (!(await reader.read()).done) continue;
      } finally {
        reader.releaseLock();
      }
    }
  });

  it("renders usage, run history, and maintenance without a rate-limits panel", async () => {
    const html = await renderSettingsCategory("advanced");

    expect(html).toContain("Runs started");
    expect(html).toContain("Run cost (USD)");
    expect(html).toContain(">3<");
    expect(html).toContain('id="maintenance"');
    expect(html).toContain(">Maintenance<");
    expect(html).toContain(">Retention and exports<");
    expect(html).not.toContain('id="rate-limits"');
    expect(html).toContain("Maintenance island");
    expect(html).not.toContain("Verify setup island");
    expect(html).not.toContain("GitHub integration island");
    expect(html).not.toContain("Workspace identity island");
  });

  it("omits private run controls and maintenance for ordinary members", async () => {
    const html = await renderSettingsCategory("advanced", false);

    expect(html).toContain("Runs started");
    expect(html).not.toContain('id="rate-limits"');
    expect(html).not.toContain('id="maintenance"');
    expect(html).not.toContain(">Maintenance<");
    expect(html).not.toContain(">Retention and exports<");
    expect(html).not.toContain(
      "Manage how long this workspace keeps run content and request private exports.",
    );
    expect(html).not.toContain("Maintenance island");
  });

  it("distinguishes zero started runs from unavailable or partial usage", async () => {
    const empty = await renderStream(
      settingsCategory("advanced", false, {
        usage: Promise.resolve({
          ...workspaceUsage,
          totalRuns: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalCostUsd: 0,
        }),
      }),
    );
    expect(empty).toContain("No runs have started yet");
    expect(empty).not.toContain("Runs started");
    const partial = await renderStream(
      settingsCategory("advanced", false, {
        usage: Promise.resolve({
          ...workspaceUsage,
          totalCostUsd: null,
          costUnavailable: true,
          tokensUnavailable: true,
          hasEstimatedTokens: true,
        }),
      }),
    );
    expect(partial).not.toContain("No runs have started yet");
    expect(partial).toContain("No reliable usage data");
    expect(partial).toContain("Partial total with estimates.");
  });

  it("does not render invitations for ordinary members", async () => {
    const html = await renderSettingsCategory("workspace", false);
    expect(html).toContain("Workspace members island");
    expect(html).not.toContain("Edit profile");
    expect(html).not.toContain(">Invitations<");
    expect(html).not.toContain("Invite member");
  });

  it("keeps team and OAuth administration in Workspace and account tasks in Personal", async () => {
    const props = {
      personalConnections: <p>Personal connected clients</p>,
      personalProviderAccess: <p>Personal provider access</p>,
      personalSlack: <p>Personal Slack account</p>,
      workspaceOAuthClients: <p>Restricted workspace registration</p>,
    };
    const [workspace, memberWorkspace, personal] = await Promise.all([
      renderStream(settingsCategory("workspace", true, props)),
      renderStream(settingsCategory("workspace", false, props)),
      renderStream(settingsCategory("personal", false, props)),
    ]);

    expect(workspace).toContain('id="members"');
    expect(workspace.indexOf('id="members"')).toBeLessThan(workspace.indexOf(">Invitations<"));
    expect(workspace).toContain("Restricted workspace registration");
    expect(workspace).not.toContain('id="profile"');
    expect(workspace).not.toContain("Personal provider access");
    expect(workspace).not.toContain("Personal connected clients");
    expect(memberWorkspace).not.toContain("Restricted workspace registration");
    expect(personal).toContain('id="profile"');
    expect(personal).toContain("Personal provider access");
    expect(personal).toContain("Personal connected clients");
    expect(personal.indexOf("Personal provider access")).toBeLessThan(
      personal.indexOf("Personal Slack account"),
    );
    expect(personal.indexOf("Personal Slack account")).toBeLessThan(
      personal.indexOf("Personal connected clients"),
    );
    expect(workspace).not.toContain("Personal Slack account");
    expect(personal).not.toContain("Restricted workspace registration");
    expect(personal).not.toContain('id="members"');
  });

  it("keeps GitHub available if integration details fail", async () => {
    const html = await renderStream(
      settingsCategory("integrations", true, {
        setupData: rejected("settings details"),
      }),
    );

    expect(html).toContain("GitHub integration island");
    expect(html.replaceAll(/<!--.*?-->/gu, "")).toContain("Couldn’t load integration details.");
  });

  it("explains the scope of Usage and Retention", async () => {
    const html = await renderStream(
      settingsCategory("advanced", true, { runHistory: <p>Factory retention and exports</p> }),
    );

    expect(html).toContain(
      "All-time usage for this workspace, including failed runs. Cost is based on reported or estimated usage, not your provider bill.",
    );
    expect(html).toContain(
      "Manage how long each factory keeps run content and request private exports of this workspace.",
    );
    expect(html).toContain("<p>Factory retention and exports</p>");
    expect(html).toContain("?category=integrations#runtime");
    expect(html).not.toContain("Recover stalled work and refresh linked Linear and GitHub state.");
  });

  it("uses geometry-stable section loading and error states", () => {
    const loading = renderToStaticMarkup(
      createElement(SettingsSectionFallback, {
        anchors: ["repository", "linear", "sandbox", "workspace-secrets"],
        label: "integration details",
      }),
    );
    const error = renderToStaticMarkup(
      createElement(SettingsSectionError, { label: "Usage", minHeight: "min-h-72" }),
    );

    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('aria-label="Loading integration details"');
    // One placeholder per section behind the boundary, each about its loaded height.
    expect(loading.match(/data-settings-placeholder="/g)).toHaveLength(4);
    expect(loading).toContain('data-settings-placeholder="sandbox"');
    expect(loading).toContain("h-96");
    expect(loading).toContain("space-y-7 sm:space-y-8");
    expect(loading).not.toContain("min-h-52");
    expect(error).toContain('role="alert"');
    expect(error).toContain("min-h-72");
  });

  it("holds a placeholder for every integrations section while its details stream", async () => {
    const stream = await renderToReadableStream(
      settingsCategory("integrations", true, { setupData: new Promise<never>(() => undefined) }),
    );
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let html = "";
    try {
      // The shell flushes in several chunks before React waits on the pending details.
      while (!html.includes('data-settings-placeholder="verify"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        html += decoder.decode(chunk.value, { stream: true });
      }
      for (const anchor of [
        "repository",
        "linear",
        "sandbox",
        "run-concurrency",
        "workspace-secrets",
        "factory-configuration",
        "pipeline",
        "delivery-policy",
        "runtime",
        "verify",
      ]) {
        expect(html).toContain(`data-settings-placeholder="${anchor}"`);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  });

  it("leaves the page-level main landmark to the authenticated app shell", async () => {
    const html = await renderSettingsCategory("integrations");

    expect(html).not.toContain("<main");
    expect(html).toContain('class="min-h-full bg-sheet dark:bg-canvas"');
    expect(html).toContain('<h1 class="type-page-title max-lg:sr-only">Integrations</h1>');
  });
});
