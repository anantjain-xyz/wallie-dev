import { createElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/settings/settings-nav", () => ({
  SETTINGS_SECTIONS: [
    { id: "profile", label: "Profile" },
    { id: "provider-access", label: "Provider access" },
    { id: "slack-account", label: "Slack account" },
    { id: "connected-clients", label: "My connected apps" },
  ],
  SettingsNav: () => <p>Settings outline island</p>,
}));
vi.mock("@/features/settings/islands/integration-islands", () => ({
  GithubIntegrationIsland: ({
    disconnectForm,
    initialFeedback,
  }: {
    disconnectForm?: ReactNode;
    initialFeedback: { text: string } | null;
  }) => (
    <div>
      <p data-github-feedback={initialFeedback?.text}>GitHub integration island</p>
      {disconnectForm}
    </div>
  ),
  LinearIntegrationIsland: ({ stageRoutingHref }: { stageRoutingHref?: string }) => (
    <p data-stage-routing={stageRoutingHref}>Linear integration island</p>
  ),
  RepositoryIntegrationIsland: () => <p>Repository integration island</p>,
  RuntimeIntegrationIsland: () => <p>Runtime integration island</p>,
  VercelIntegrationIsland: () => <p>Sandbox integration island</p>,
  WorkspaceSecretsIntegrationIsland: () => <p>Workspace secrets island</p>,
}));
vi.mock("@/features/settings/default-delivery-policy", () => ({
  DefaultDeliveryPolicy: () => <p>Delivery policy island</p>,
}));
vi.mock("@/features/settings/islands/setup-usage-islands", () => ({
  MaintenanceIsland: () => <p>Maintenance island</p>,
  RunExportsIsland: () => <p>Run exports island</p>,
  VerifySetupIsland: () => <p>Verify setup island</p>,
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

import type { SettingsSetupData, WorkspaceUsageData } from "@/features/settings/data";
import {
  SettingsServerShell,
  SettingsSectionError,
  SettingsSectionFallback,
} from "@/features/settings/settings-server-shell";
import {
  WorkspaceUsageSections,
  WorkspaceIntegrationsSections,
} from "@/features/settings/settings-shared-sections";
import { WorkspaceMemberSettings } from "@/features/settings/workspace-member-settings";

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

function initialData(canManage = true) {
  return {
    canManage,
    currentMember: { id: "member-1", role: canManage ? "owner" : "member" },
    github: null,
    workspace: { id: "workspace-1", name: "Acme", slug: "acme" },
  } as never;
}

const setupData = () =>
  Promise.resolve({
    agentConfig: { agent_provider: "codex" },
    workspaceMembers: [],
  } as never) as Promise<SettingsSetupData>;

function rejected(label: string) {
  const promise = Promise.reject(new Error(label));
  void promise.catch(() => undefined);
  return promise;
}

function settings(
  canManage = true,
  overrides?: Partial<ComponentProps<typeof SettingsServerShell>>,
) {
  return createElement(SettingsServerShell, {
    canManage,
    workspaceId: "workspace-1",
    workspaceProfile: Promise.resolve({ avatarUrl: null, fullName: "Alex" }),
    workspaceSlug: "acme",
    ...overrides,
  });
}

function integrations(overrides?: Partial<ComponentProps<typeof WorkspaceIntegrationsSections>>) {
  return createElement(WorkspaceIntegrationsSections, {
    defaultFactory: Promise.resolve({ id: "factory-1", name: "Product" }),
    githubReason: null,
    githubStatus: null,
    initialData: initialData(),
    setupData: setupData(),
    ...overrides,
  });
}

function usage(
  canManage = true,
  data: Promise<WorkspaceUsageData> = Promise.resolve(workspaceUsage),
) {
  return createElement(WorkspaceUsageSections, {
    initialData: initialData(canManage),
    usage: data,
  });
}

function members(
  canManage = true,
  overrides?: Partial<ComponentProps<typeof WorkspaceMemberSettings>>,
) {
  return createElement(WorkspaceMemberSettings, {
    initialData: initialData(canManage),
    invitations: Promise.resolve({ asOf: 0, invitations: [] }),
    setup: setupData(),
    ...overrides,
  });
}

describe("Settings server shell", () => {
  it("renders only the viewer's own sections, in page order", async () => {
    const html = await renderStream(
      settings(false, {
        personalConnections: <p>Personal connected clients</p>,
        personalProviderAccess: <p>Personal provider access</p>,
        personalSlack: <p>Personal Slack account</p>,
      }),
    );

    expect(html).toContain('<h1 class="type-page-title">Settings</h1>');
    expect(html).toContain('id="profile"');
    expect(html.indexOf('id="profile"')).toBeLessThan(html.indexOf("Personal provider access"));
    expect(html.indexOf("Personal provider access")).toBeLessThan(
      html.indexOf("Personal Slack account"),
    );
    expect(html.indexOf("Personal Slack account")).toBeLessThan(
      html.indexOf("Personal connected clients"),
    );
    // Workspace configuration lives in the Workspace area now.
    expect(html).toContain('href="/w/acme/workspace"');
    for (const workspaceOnly of ['id="members"', 'id="github"', 'id="usage"', "Invitations"]) {
      expect(html).not.toContain(workspaceOnly);
    }
  });

  it("keeps personal connections usable if the profile read fails", async () => {
    const html = await renderStream(
      settings(false, {
        personalConnections: <p>Personal connected clients</p>,
        workspaceProfile: rejected("your profile"),
      }),
    );

    expect(html).toContain('id="profile"');
    expect(html.replaceAll(/<!--.*?-->/g, "")).toContain("Could not load your profile.");
    expect(html).toContain("Personal connected clients");
  });

  it("leaves the page-level main landmark to the authenticated app shell", async () => {
    const html = await renderStream(settings());

    expect(html).not.toContain("<main");
    expect(html).toContain('class="min-h-full bg-sheet dark:bg-canvas"');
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
});

describe("Workspace → Integrations sections", () => {
  it("renders the shared connections, Verify setup and the default factory's interim editors", async () => {
    const markup = (await renderStream(integrations())).replaceAll(/<!--.*?-->/gu, "");

    for (const island of [
      "GitHub integration island",
      "Repository integration island",
      "Linear integration island",
      "Sandbox integration island",
      "Workspace secrets island",
      "Verify setup island",
      "Delivery policy island",
      "Runtime integration island",
    ]) {
      expect(markup).toContain(island);
    }
    expect(markup.indexOf("GitHub integration island")).toBeLessThan(
      markup.indexOf("Repository integration island"),
    );
    // Linear stage routing is edited on Factory → Connectors.
    expect(markup).toContain('data-stage-routing="/w/acme/connectors#linear-stage-routing"');
    // The pipeline is edited in Runtime & Releases; connectors moved to Factory → Connectors.
    expect(markup).not.toContain('id="pipeline"');
    expect(markup).not.toContain('id="connector-resources"');
  });

  it("renders the GitHub callback message on the server for the island", async () => {
    const data = { ...(initialData() as object), github: { installation: null } } as never;
    const html = await renderStream(
      integrations({ githubReason: "not_org_admin", githubStatus: "failed", initialData: data }),
    );

    expect(html).toContain(
      'data-github-feedback="Only an owner of this GitHub organization can connect its installation.',
    );
  });

  it.each([
    [true, true],
    [false, false],
  ])(
    "renders the GitHub disconnect form on the server only for managers (%s)",
    async (canManage, shown) => {
      const data = {
        ...(initialData(canManage) as object),
        github: { installation: null },
      } as never;
      const html = await renderStream(integrations({ initialData: data }));

      expect(html.includes('action="/api/github/disconnect"')).toBe(shown);
    },
  );

  it("keeps GitHub available if integration details fail", async () => {
    const html = await renderStream(integrations({ setupData: rejected("settings details") }));

    expect(html).toContain("GitHub integration island");
    expect(html.replaceAll(/<!--.*?-->/gu, "")).toContain("Couldn’t load integration details.");
  });

  it("holds a placeholder for every integrations section while its details stream", async () => {
    // React holds back a small shell while boundaries are pending; the Workspace page's header
    // and navigation precede these sections, so stand in for them with some leading content.
    const stream = await renderToReadableStream(
      createElement(
        "div",
        null,
        createElement("p", null, "Workspace page header ".repeat(1000)),
        integrations({ setupData: new Promise<never>(() => undefined) }),
      ),
    );
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let html = "";
    try {
      // The shell flushes in several chunks before React waits on the pending details.
      while (!html.includes('data-settings-placeholder="runtime"')) {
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
        "verify",
        "factory-configuration",
        "delivery-policy",
        "runtime",
      ]) {
        expect(html).toContain(`data-settings-placeholder="${anchor}"`);
      }
      expect(html).not.toContain('data-settings-placeholder="pipeline"');
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  });
});

describe("Workspace → Usage & retention sections", () => {
  it("renders usage, run exports and maintenance for managers", async () => {
    const html = await renderStream(usage());

    expect(html).toContain("Runs started");
    expect(html).toContain("Run cost (USD)");
    expect(html).toContain(">3<");
    expect(html).toContain('id="run-exports"');
    expect(html).toContain(">Run exports<");
    expect(html).toContain("Run exports island");
    expect(html).toContain('id="maintenance"');
    expect(html).toContain("Maintenance island");
    // Retention is per factory, on Factory → Policies.
    expect(html).not.toContain('id="run-history"');
    expect(html).toContain('href="/w/acme/policies#run-retention"');
    expect(html).toContain('href="/w/acme/workspace/integrations#runtime"');
    expect(html).not.toContain('id="rate-limits"');
  });

  it("omits exports and maintenance for ordinary members", async () => {
    const html = await renderStream(usage(false));

    expect(html).toContain("Runs started");
    expect(html).not.toContain('id="run-exports"');
    expect(html).not.toContain('id="maintenance"');
    expect(html).not.toContain("Run exports island");
    expect(html).not.toContain("Maintenance island");
  });

  it("distinguishes zero started runs from unavailable or partial usage", async () => {
    const empty = await renderStream(
      usage(
        false,
        Promise.resolve({
          ...workspaceUsage,
          totalRuns: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalCostUsd: 0,
        }),
      ),
    );
    expect(empty).toContain("No runs have started yet");
    expect(empty).not.toContain("Runs started");
    const partial = await renderStream(
      usage(
        false,
        Promise.resolve({
          ...workspaceUsage,
          totalCostUsd: null,
          costUnavailable: true,
          tokensUnavailable: true,
          hasEstimatedTokens: true,
        }),
      ),
    );
    expect(partial).not.toContain("No runs have started yet");
    expect(partial).toContain("No reliable usage data");
    expect(partial).toContain("Partial total with estimates.");
  });
});

describe("Workspace → Members sections", () => {
  it.each([
    ["invitations", "invitations", ["Workspace members island"]],
    ["active members", "setup", ["No pending invitations"]],
  ] as const)("isolates failure of %s from the other reads", async (label, key, healthy) => {
    const html = await renderStream(members(true, { [key]: rejected(label) }));
    expect(html).toContain('id="members"');
    expect(html).toContain(">Members<");
    expect(html.replaceAll(/<!--.*?-->/g, "")).toContain(`Could not load ${label}.`);
    for (const text of healthy) expect(html).toContain(text);
    if (key === "invitations") expect(html).not.toContain("No pending invitations");
  });

  it("keeps the Members heading and anchor while the subsections load", async () => {
    const setup = Promise.withResolvers<SettingsSetupData>();
    const stream = await renderToReadableStream(members(true, { setup: setup.promise }));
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
      setup.resolve(await setupData());
      try {
        while (!(await reader.read()).done) continue;
      } finally {
        reader.releaseLock();
      }
    }
  });

  it("does not render invitations for ordinary members", async () => {
    const html = await renderStream(members(false));
    expect(html).toContain("Workspace members island");
    expect(html).not.toContain(">Invitations<");
    expect(html).not.toContain("Invite member");
  });
});
