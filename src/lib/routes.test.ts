import { describe, expect, it } from "vitest";

import {
  factoryCredentialSetupPath,
  factoryDeliveryPolicyPath,
  factoryLinearStageRoutingPath,
  factoryPoliciesSectionPath,
  factoryRunRetentionPath,
  factorySettingsApiPath,
  factorySettingsPath,
  loginPath,
  onboardingWorkspacePath,
  personalCodexConnectReturnPath,
  personalSettingsPath,
  settingsCategoryPath,
  workspaceAppConnectionsPath,
  workspaceAreaPath,
  workspaceBasePath,
  workspaceConnectorsPath,
  workspaceDangerZonePath,
  workspaceFactoriesPath,
  workspaceFactoryListPath,
  workspaceArchivedFactoryPath,
  workspaceFactoryMembersPath,
  workspaceFactoryRowPath,
  workspaceGeneralPath,
  workspaceGitHubCallbackReturnPath,
  workspaceIntegrationsPath,
  workspaceMembersPath,
  workspaceOAuthClientsPath,
  workspaceOnboardingPath,
  workspacePersonalSlackPath,
  workspacePoliciesPath,
  workspaceSessionDetailPath,
  workspaceSessionsPath,
  workspaceSettingsPath,
  workspaceUsageAndRetentionPath,
} from "@/lib/routes";

describe("workspace route helpers", () => {
  it("builds the workspace home path (pipeline board)", () => {
    expect(workspaceBasePath("northwind-labs")).toBe("/w/northwind-labs");
  });

  it("builds a sessions list path with query params", () => {
    expect(
      workspaceSessionsPath("northwind-labs", {
        phase: "product",
        q: "realtime",
      }),
    ).toBe("/w/northwind-labs/sessions?phase=product&q=realtime");
  });

  it("builds detail and settings paths", () => {
    expect(workspaceSessionDetailPath("northwind-labs", 101)).toBe(
      "/w/northwind-labs/sessions/101",
    );
    expect(workspaceOnboardingPath("northwind-labs")).toBe("/w/northwind-labs/onboarding");
    expect(workspaceSettingsPath("northwind-labs")).toBe("/w/northwind-labs/settings");
    expect(
      workspaceSettingsPath("northwind-labs", {
        github: "connected",
      }),
    ).toBe("/w/northwind-labs/settings?github=connected");
  });

  it("builds the factory connectors path with its scope and Slack return", () => {
    expect(workspaceConnectorsPath("northwind-labs")).toBe("/w/northwind-labs/connectors");
    expect(
      workspaceConnectorsPath("northwind-labs", {
        factory: "factory-1",
        connector: "slack",
        slackResult: "installed",
      }),
    ).toBe("/w/northwind-labs/connectors?factory=factory-1&connector=slack&slackResult=installed");
  });

  it("builds the factory Policies page and its settings endpoint", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    expect(workspacePoliciesPath("northwind-labs", { factory })).toBe(
      `/w/northwind-labs/policies?factory=${factory}`,
    );
    expect(factorySettingsApiPath("ws-1")).toBe("/api/workspaces/ws-1/factory-definition/settings");
    expect(factorySettingsApiPath("ws-1", factory)).toBe(
      `/api/workspaces/ws-1/factories/${factory}/definition/settings`,
    );
  });

  it("links to one factory's Linear stage routing on its Connectors page", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    expect(factoryLinearStageRoutingPath("northwind-labs", factory)).toBe(
      `/w/northwind-labs/connectors?factory=${factory}#linear-stage-routing`,
    );
  });

  it("links to each section of one factory's Policies page", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    const policies = `/w/northwind-labs/policies?factory=${factory}`;
    expect(factoryRunRetentionPath("northwind-labs", factory)).toBe(`${policies}#run-retention`);
    expect(factoryDeliveryPolicyPath("northwind-labs", factory)).toBe(
      `${policies}#delivery-policy`,
    );
    expect(factoryPoliciesSectionPath("northwind-labs", factory, "execution-policy")).toBe(
      `${policies}#execution-policy`,
    );
    expect(factoryPoliciesSectionPath("northwind-labs", factory, "review-ready-hold")).toBe(
      `${policies}#review-ready-hold`,
    );
  });

  it("builds auth and onboarding paths", () => {
    expect(loginPath("/w/northwind-labs")).toBe("/login?next=%2Fw%2Fnorthwind-labs");
    expect(onboardingWorkspacePath()).toBe("/onboarding/workspace");
  });
});

// Pins the exact URL every semantic Settings helper produces today. Later PRs
// that move a destination change its row here, and only its row.
describe("semantic settings destinations", () => {
  const slug = "northwind-labs";
  const factory = "6b1f0c7e-2f4c-4d7e-9d2a-0c5f3b8a1e42";
  const settings = `/w/${slug}/settings`;

  it.each<[string, string, string]>([
    [
      "category: integrations",
      settingsCategoryPath(slug, "integrations"),
      `${settings}?category=integrations`,
    ],
    [
      "category: workspace",
      settingsCategoryPath(slug, "workspace"),
      `${settings}?category=workspace`,
    ],
    ["category: advanced", settingsCategoryPath(slug, "advanced"), `${settings}?category=advanced`],
    ["category: personal", settingsCategoryPath(slug, "personal"), `${settings}?category=personal`],

    ["workspace general", workspaceGeneralPath(slug), `${settings}?category=workspace#workspace`],
    ["workspace members", workspaceMembersPath(slug), `${settings}?category=workspace#members`],
    [
      "workspace danger zone",
      workspaceDangerZonePath(slug),
      `${settings}?category=workspace#danger-zone`,
    ],
    [
      "workspace factories",
      workspaceFactoriesPath(slug),
      `${settings}?category=workspace#factories`,
    ],
    [
      "workspace factory setup",
      workspaceFactoriesPath(slug, factory),
      `${settings}?category=workspace&factory=${factory}#factory-setup`,
    ],
    ["factory list", workspaceFactoryListPath(slug), `${settings}?category=workspace#factories`],
    [
      "factory list keeping the selection",
      workspaceFactoryListPath(slug, factory),
      `${settings}?category=workspace&factory=${factory}#factories`,
    ],
    [
      "factory members (on the factory's Access page)",
      workspaceFactoryMembersPath(slug, factory),
      `/w/${slug}/governance?factory=${factory}#factory-members`,
    ],
    [
      "archived factory restore panel",
      workspaceArchivedFactoryPath(slug, factory),
      `${settings}?category=workspace&manageFactory=${factory}#factory-management`,
    ],
    [
      "factory list row",
      workspaceFactoryRowPath(slug, factory),
      `${settings}?category=workspace#factory-row-${factory}`,
    ],
    [
      "OAuth clients",
      workspaceOAuthClientsPath(slug),
      `${settings}?category=workspace#oauth-clients`,
    ],
    [
      "OAuth clients after a cursor",
      workspaceOAuthClientsPath(slug, { afterOAuthClient: "c1", afterOAuthGrant: "g1" }),
      `${settings}?category=workspace&afterOAuthClient=c1&afterOAuthGrant=g1#oauth-clients`,
    ],
    [
      "workspace app connections",
      workspaceAppConnectionsPath(slug, { afterOAuthGrant: "g1" }),
      `${settings}?category=workspace&afterOAuthGrant=g1#workspace-oauth-connections`,
    ],
    [
      "workspace app connections, both cursors",
      workspaceAppConnectionsPath(slug, { afterOAuthClient: "c1", afterOAuthGrant: "g1" }),
      `${settings}?category=workspace&afterOAuthClient=c1&afterOAuthGrant=g1#workspace-oauth-connections`,
    ],

    ["integrations", workspaceIntegrationsPath(slug), `${settings}?category=integrations`],
    [
      "integrations for a factory",
      workspaceIntegrationsPath(slug, undefined, { factory }),
      `${settings}?category=integrations&factory=${factory}`,
    ],
    [
      "integrations: github",
      workspaceIntegrationsPath(slug, "github"),
      `${settings}?category=integrations#github`,
    ],
    [
      "integrations: github for a factory",
      workspaceIntegrationsPath(slug, "github", { factory }),
      `${settings}?category=integrations&factory=${factory}#github`,
    ],
    [
      "integrations: repositories",
      workspaceIntegrationsPath(slug, "repositories"),
      `${settings}?category=integrations#repository`,
    ],
    [
      "integrations: repositories for a factory",
      workspaceIntegrationsPath(slug, "repositories", { factory }),
      `${settings}?category=integrations&factory=${factory}#repository`,
    ],
    [
      "integrations: linear",
      workspaceIntegrationsPath(slug, "linear"),
      `${settings}?category=integrations#linear`,
    ],
    [
      "integrations: sandbox",
      workspaceIntegrationsPath(slug, "sandbox"),
      `${settings}?category=integrations#sandbox`,
    ],
    [
      "integrations: workspace secrets",
      workspaceIntegrationsPath(slug, "workspace-secrets"),
      `${settings}?category=integrations#workspace-secrets`,
    ],
    [
      "integrations: verify setup",
      workspaceIntegrationsPath(slug, "verify-setup"),
      `${settings}?category=integrations#verify`,
    ],
    [
      "integrations via hash router",
      workspaceIntegrationsPath(slug, undefined, { viaHashRouter: true }),
      settings,
    ],
    [
      "integrations: sandbox via hash router",
      workspaceIntegrationsPath(slug, "sandbox", { viaHashRouter: true }),
      `${settings}#sandbox`,
    ],
    [
      "integrations: verify setup via hash router",
      workspaceIntegrationsPath(slug, "verify-setup", { viaHashRouter: true }),
      `${settings}#verify`,
    ],
    [
      "integrations: workspace secrets via hash router",
      workspaceIntegrationsPath(slug, "workspace-secrets", { viaHashRouter: true }),
      `${settings}#workspace-secrets`,
    ],
    [
      "GitHub callback return",
      workspaceGitHubCallbackReturnPath(slug, "connected"),
      `${settings}?github=connected`,
    ],

    ["usage", workspaceUsageAndRetentionPath(slug), `${settings}?category=advanced#usage`],
    [
      "usage (explicit)",
      workspaceUsageAndRetentionPath(slug, "usage"),
      `${settings}?category=advanced#usage`,
    ],
    [
      "retention and exports",
      workspaceUsageAndRetentionPath(slug, "retention-and-exports"),
      `${settings}?category=advanced#run-history`,
    ],
    [
      "maintenance",
      workspaceUsageAndRetentionPath(slug, "maintenance"),
      `${settings}?category=advanced#maintenance`,
    ],

    ["personal", personalSettingsPath(slug), `${settings}?category=personal`],
    [
      "personal: profile",
      personalSettingsPath(slug, "profile"),
      `${settings}?category=personal#profile`,
    ],
    [
      "personal: provider access",
      personalSettingsPath(slug, "provider-access"),
      `${settings}?category=personal#provider-access`,
    ],
    [
      "personal: provider access for a provider",
      personalSettingsPath(slug, "provider-access", { provider: "claude" }),
      `${settings}?category=personal&provider=claude#provider-access`,
    ],
    [
      "personal: connected apps",
      personalSettingsPath(slug, "connected-apps"),
      `${settings}?category=personal#connected-clients`,
    ],
    [
      "personal: connected apps history after a cursor",
      personalSettingsPath(slug, "connected-apps", { oauthView: "history", afterOAuthGrant: "g1" }),
      `${settings}?category=personal&oauthView=history&afterOAuthGrant=g1#connected-clients`,
    ],
    [
      "personal: connected apps after a cursor",
      personalSettingsPath(slug, "connected-apps", { afterOAuthGrant: "g1" }),
      `${settings}?category=personal&afterOAuthGrant=g1#connected-clients`,
    ],
    [
      "personal: Slack account",
      workspacePersonalSlackPath(slug),
      `${settings}?category=personal#slack-account`,
    ],
    [
      "personal: Slack account after a link callback",
      workspacePersonalSlackPath(slug, "linked"),
      `${settings}?category=personal&slackResult=linked#slack-account`,
    ],
    ["Codex connect return", personalCodexConnectReturnPath(slug), settings],
    [
      "factory credential setup",
      factoryCredentialSetupPath(slug),
      `${settings}?category=integrations#provider-access`,
    ],

    [
      "factory delivery policy",
      factorySettingsPath(slug, "delivery-policy"),
      `${settings}?category=integrations#delivery-policy`,
    ],
    [
      "factory agent runtime",
      factorySettingsPath(slug, "agent-runtime"),
      `${settings}?category=integrations#runtime`,
    ],
    [
      "factory execution budgets",
      factorySettingsPath(slug, "execution-budgets"),
      `${settings}?category=integrations#coding-agent`,
    ],
    [
      "factory pipeline",
      factorySettingsPath(slug, "pipeline"),
      `${settings}?category=integrations#pipeline`,
    ],
    [
      "default factory",
      factorySettingsPath(slug, "default-factory"),
      `${settings}?category=integrations#factory-configuration`,
    ],
    [
      "default factory via hash router",
      factorySettingsPath(slug, "default-factory", { viaHashRouter: true }),
      `${settings}#factory-configuration`,
    ],
  ])("%s", (_name, actual, expected) => {
    expect(actual).toBe(expected);
  });
});

describe("workspace area pages", () => {
  it("puts General at the area index and every other page one segment below", () => {
    const pages = ["general", "members", "factories", "integrations", "access", "usage"] as const;
    expect(pages.map((page) => workspaceAreaPath("northwind-labs", page))).toEqual([
      "/w/northwind-labs/workspace",
      "/w/northwind-labs/workspace/members",
      "/w/northwind-labs/workspace/factories",
      "/w/northwind-labs/workspace/integrations",
      "/w/northwind-labs/workspace/access",
      "/w/northwind-labs/workspace/usage",
    ]);
    expect(workspaceAreaPath("northwind-labs")).toBe("/w/northwind-labs/workspace");
  });

  it("keeps query parameters", () => {
    expect(workspaceAreaPath("northwind-labs", "factories", { manageFactory: "abc" })).toBe(
      "/w/northwind-labs/workspace/factories?manageFactory=abc",
    );
  });
});
