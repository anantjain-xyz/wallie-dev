import { describe, expect, it } from "vitest";

import {
  workspaceBotPath,
  factoryCredentialSetupPath,
  factorySettingsApiPath,
  factorySettingsPath,
  loginPath,
  onboardingWorkspacePath,
  personalCodexConnectReturnPath,
  personalSettingsPath,
  signupPath,
  workspaceAppConnectionsPath,
  workspaceAreaPath,
  workspaceBasePath,
  workspaceConnectorsPath,
  workspaceDangerZonePath,
  workspaceFactoriesPath,
  workspaceFactoryListPath,
  workspaceArchivedFactoryPath,
  workspaceAutomationPreviewPath,
  workspaceFactoryDefinitionPath,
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
  it("puts the default bot at /wallie", () => {
    expect(workspaceBotPath("acme")).toBe("/w/acme/wallie");
  });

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

  it("builds the Factory Automations and Runtime & Releases paths outside Settings", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    expect(workspaceAutomationPreviewPath("northwind-labs")).toBe("/w/northwind-labs/automations");
    expect(
      workspaceAutomationPreviewPath("northwind-labs", {
        factory,
        automation: "rule",
        mode: "new",
      }),
    ).toBe(`/w/northwind-labs/automations?factory=${factory}&automation=rule&mode=new`);
    expect(workspaceFactoryDefinitionPath("northwind-labs")).toBe("/w/northwind-labs/definition");
    expect(
      workspaceFactoryDefinitionPath("northwind-labs", {
        factory,
        draft: "d1",
        reviewActivation: 2,
      }),
    ).toBe(`/w/northwind-labs/definition?factory=${factory}&draft=d1&reviewActivation=2`);
  });

  it("builds auth and onboarding paths", () => {
    expect(loginPath("/w/northwind-labs")).toBe("/login?next=%2Fw%2Fnorthwind-labs");
    expect(signupPath()).toBe("/login?mode=signup");
    expect(signupPath("")).toBe("/login?mode=signup");
    expect(signupPath("/w/northwind-labs")).toBe("/login?mode=signup&next=%2Fw%2Fnorthwind-labs");
    expect(onboardingWorkspacePath()).toBe("/onboarding/workspace");
  });
});

// Pins the exact URL every semantic destination helper produces. A later PR that moves a
// destination changes its row here, and only its row.
describe("semantic settings destinations", () => {
  const slug = "northwind-labs";
  const factory = "6b1f0c7e-2f4c-4d7e-9d2a-0c5f3b8a1e42";
  const settings = `/w/${slug}/settings`;
  const area = `/w/${slug}/workspace`;

  it.each<[string, string, string]>([
    ["workspace general", workspaceGeneralPath(slug), `${area}#workspace`],
    ["workspace members", workspaceMembersPath(slug), `${area}/members#members`],
    ["workspace danger zone", workspaceDangerZonePath(slug), `${area}#danger-zone`],
    ["workspace factories", workspaceFactoriesPath(slug), `${area}/factories#factories`],
    [
      "workspace factory setup",
      workspaceFactoriesPath(slug, factory),
      `${area}/factories?factory=${factory}#factory-setup`,
    ],
    ["factory list", workspaceFactoryListPath(slug), `${area}/factories#factories`],
    [
      "factory list keeping the selection",
      workspaceFactoryListPath(slug, factory),
      `${area}/factories?factory=${factory}#factories`,
    ],
    [
      "factory members (on the factory's Access page)",
      workspaceFactoryMembersPath(slug, factory),
      `/w/${slug}/governance?factory=${factory}#factory-members`,
    ],
    [
      "archived factory restore panel",
      workspaceArchivedFactoryPath(slug, factory),
      `${area}/factories?manageFactory=${factory}#factory-management`,
    ],
    [
      "factory list row",
      workspaceFactoryRowPath(slug, factory),
      `${area}/factories#factory-row-${factory}`,
    ],
    ["OAuth clients", workspaceOAuthClientsPath(slug), `${area}/access#oauth-clients`],
    [
      "OAuth clients after a cursor",
      workspaceOAuthClientsPath(slug, { afterOAuthClient: "c1", afterOAuthGrant: "g1" }),
      `${area}/access?afterOAuthClient=c1&afterOAuthGrant=g1#oauth-clients`,
    ],
    [
      "workspace app connections",
      workspaceAppConnectionsPath(slug, { afterOAuthGrant: "g1" }),
      `${area}/access?afterOAuthGrant=g1#workspace-oauth-connections`,
    ],
    [
      "workspace app connections, both cursors",
      workspaceAppConnectionsPath(slug, { afterOAuthClient: "c1", afterOAuthGrant: "g1" }),
      `${area}/access?afterOAuthClient=c1&afterOAuthGrant=g1#workspace-oauth-connections`,
    ],

    ["integrations", workspaceIntegrationsPath(slug), `${area}/integrations`],
    [
      "integrations for a factory",
      workspaceIntegrationsPath(slug, undefined, { factory }),
      `${area}/integrations?factory=${factory}`,
    ],
    [
      "integrations: github",
      workspaceIntegrationsPath(slug, "github"),
      `${area}/integrations#github`,
    ],
    [
      "integrations: github for a factory",
      workspaceIntegrationsPath(slug, "github", { factory }),
      `${area}/integrations?factory=${factory}#github`,
    ],
    [
      "integrations: repositories",
      workspaceIntegrationsPath(slug, "repositories"),
      `${area}/integrations#repository`,
    ],
    [
      "integrations: repositories for a factory",
      workspaceIntegrationsPath(slug, "repositories", { factory }),
      `${area}/integrations?factory=${factory}#repository`,
    ],
    [
      "integrations: linear",
      workspaceIntegrationsPath(slug, "linear"),
      `${area}/integrations#linear`,
    ],
    [
      "integrations: sandbox",
      workspaceIntegrationsPath(slug, "sandbox"),
      `${area}/integrations#sandbox`,
    ],
    [
      "integrations: run concurrency",
      workspaceIntegrationsPath(slug, "run-concurrency"),
      `${area}/integrations#run-concurrency`,
    ],
    [
      "integrations: workspace secrets",
      workspaceIntegrationsPath(slug, "workspace-secrets"),
      `${area}/integrations#workspace-secrets`,
    ],
    [
      "integrations: verify setup",
      workspaceIntegrationsPath(slug, "verify-setup"),
      `${area}/integrations#verify`,
    ],
    [
      "GitHub callback return",
      workspaceGitHubCallbackReturnPath(slug, "connected"),
      `${area}/integrations?github=connected`,
    ],
    [
      "GitHub callback return with a reason",
      workspaceGitHubCallbackReturnPath(slug, "failed", "not_org_admin"),
      `${area}/integrations?github=failed&reason=not_org_admin`,
    ],

    ["usage", workspaceUsageAndRetentionPath(slug), `${area}/usage#usage`],
    ["usage (explicit)", workspaceUsageAndRetentionPath(slug, "usage"), `${area}/usage#usage`],
    [
      "run exports",
      workspaceUsageAndRetentionPath(slug, "run-exports"),
      `${area}/usage#run-exports`,
    ],
    [
      "maintenance",
      workspaceUsageAndRetentionPath(slug, "maintenance"),
      `${area}/usage#maintenance`,
    ],

    ["personal", personalSettingsPath(slug), settings],
    ["personal: profile", personalSettingsPath(slug, "profile"), `${settings}#profile`],
    [
      "personal: provider access",
      personalSettingsPath(slug, "provider-access"),
      `${settings}#provider-access`,
    ],
    [
      "personal: provider access for a provider",
      personalSettingsPath(slug, "provider-access", { provider: "claude" }),
      `${settings}?provider=claude#provider-access`,
    ],
    [
      "personal: connected apps",
      personalSettingsPath(slug, "connected-apps"),
      `${settings}#connected-clients`,
    ],
    [
      "personal: connected apps history after a cursor",
      personalSettingsPath(slug, "connected-apps", { oauthView: "history", afterOAuthGrant: "g1" }),
      `${settings}?oauthView=history&afterOAuthGrant=g1#connected-clients`,
    ],
    [
      "personal: connected apps after a cursor",
      personalSettingsPath(slug, "connected-apps", { afterOAuthGrant: "g1" }),
      `${settings}?afterOAuthGrant=g1#connected-clients`,
    ],
    [
      "personal: leave workspace",
      personalSettingsPath(slug, "leave-workspace"),
      `${settings}#leave-workspace`,
    ],
    ["personal: Slack account", workspacePersonalSlackPath(slug), `${settings}#slack-account`],
    [
      "personal: Slack account after a link callback",
      workspacePersonalSlackPath(slug, "linked"),
      `${settings}?slackResult=linked#slack-account`,
    ],
    ["Codex connect return", personalCodexConnectReturnPath(slug), settings],
    ["factory credential setup", factoryCredentialSetupPath(slug), `${settings}#provider-access`],

    [
      "default factory delivery policy",
      factorySettingsPath(slug, "delivery-policy"),
      `${area}/integrations#delivery-policy`,
    ],
    [
      "default factory agent runtime",
      factorySettingsPath(slug, "agent-runtime"),
      `${area}/integrations#runtime`,
    ],
    [
      "default factory execution budgets",
      factorySettingsPath(slug, "execution-budgets"),
      `${area}/integrations#runtime`,
    ],
    [
      "default factory",
      factorySettingsPath(slug, "default-factory"),
      `${area}/integrations#factory-configuration`,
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
