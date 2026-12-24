import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => {
  const stub = (name: string) =>
    Object.assign(
      vi.fn(() => null),
      { displayName: name },
    );
  return {
    WorkspaceUsageSections: stub("WorkspaceUsageSections"),
    DangerActionsIsland: stub("DangerActionsIsland"),
    FactorySettingsProvider: stub("FactorySettingsProvider"),
    GithubIntegrationIsland: stub("GithubIntegrationIsland"),
    SettingsSectionFallback: stub("SettingsSectionFallback"),
    WorkspaceAreaNavigation: stub("WorkspaceAreaNavigation"),
    WorkspaceBotModelSection: stub("WorkspaceBotModelSection"),
    WorkspaceConnectionDetails: stub("WorkspaceConnectionDetails"),
    WorkspaceFactoriesSection: stub("WorkspaceFactoriesSection"),
    WorkspaceIdentityIsland: stub("WorkspaceIdentityIsland"),
    WorkspaceIntegrationsSections: stub("WorkspaceIntegrationsSections"),
    WorkspaceMemberSettings: stub("WorkspaceMemberSettings"),
    WorkspaceOAuthClients: stub("WorkspaceOAuthClients"),
    loadSettingsPageData: vi.fn(),
    loadWorkspaceFactoryOptions: vi.fn(),
    redirect: vi.fn((href: string) => {
      throw new Error(`redirect:${href}`);
    }),
  };
});

vi.mock("next/navigation", () => ({ redirect: mocked.redirect }));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: mocked.loadWorkspaceFactoryOptions,
}));
vi.mock("@/features/settings/data", () => ({
  loadSettingsPageData: mocked.loadSettingsPageData,
}));
vi.mock("@/features/settings/factory-settings", () => ({
  FactorySettingsProvider: mocked.FactorySettingsProvider,
}));
vi.mock("@/features/settings/islands/integration-islands", () => ({
  GithubIntegrationIsland: mocked.GithubIntegrationIsland,
}));
vi.mock("@/features/settings/islands/workspace-islands", () => ({
  DangerActionsIsland: mocked.DangerActionsIsland,
  WorkspaceIdentityIsland: mocked.WorkspaceIdentityIsland,
}));
vi.mock("@/features/settings/settings-shared-sections", () => ({
  WorkspaceUsageSections: mocked.WorkspaceUsageSections,
  categorySectionsClass: "sections",
  CONNECTION_DETAIL_ANCHORS: [],
  SettingsSectionFallback: mocked.SettingsSectionFallback,
  WorkspaceConnectionDetails: mocked.WorkspaceConnectionDetails,
  WorkspaceIntegrationsSections: mocked.WorkspaceIntegrationsSections,
}));
vi.mock("@/features/settings/workspace-area-navigation", () => ({
  WORKSPACE_AREA_SECTIONS_ID: "workspace-sections",
  WorkspaceAreaNavigation: mocked.WorkspaceAreaNavigation,
}));
vi.mock("@/features/settings/workspace-bot-model-section-lazy", () => ({
  WorkspaceBotModelSection: mocked.WorkspaceBotModelSection,
}));
vi.mock("@/features/settings/workspace-factories-section", () => ({
  WorkspaceFactoriesSection: mocked.WorkspaceFactoriesSection,
}));
vi.mock("@/features/settings/workspace-member-settings", () => ({
  WorkspaceMemberSettings: mocked.WorkspaceMemberSettings,
}));
vi.mock("@/features/settings/workspace-oauth-clients", () => ({
  WorkspaceOAuthClients: mocked.WorkspaceOAuthClients,
}));

import { WorkspaceAreaFrame, WorkspaceAreaPageView } from "@/features/settings/workspace-area-page";
import type { WorkspaceAreaPage } from "@/lib/routes";

type Role = "owner" | "admin" | "member";

const pending = () => new Promise<never>(() => undefined);

function loaderResult(role: Role) {
  const initialData = {
    canManage: role !== "member",
    currentMember: { id: "member-1", role },
    github: { installation: null, repositories: [] },
    workspace: { id: "workspace-1", name: "Northwind", slug: "northwind" },
  };
  const data = {
    initialData: Promise.resolve(initialData),
    setupData: pending(),
    usage: pending(),
    workspaceInvitations: pending(),
  };
  mocked.loadSettingsPageData.mockResolvedValue(data);
  return { data, initialData };
}

/** Every element in the tree, including elements passed through props such as `runHistory`. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  // The page frame is a plain component: walk what it renders.
  if (node.type === WorkspaceAreaFrame) {
    return elements(WorkspaceAreaFrame(node.props as Parameters<typeof WorkspaceAreaFrame>[0]));
  }
  return [
    node,
    ...Object.values(node.props).flatMap((value) =>
      Array.isArray(value) || isValidElement(value) ? elements(value as ReactNode) : [],
    ),
  ];
}

async function view(page: WorkspaceAreaPage, role: Role, searchParams = {}) {
  const loaded = loaderResult(role);
  if (!mocked.loadWorkspaceFactoryOptions.getMockImplementation()) {
    mocked.loadWorkspaceFactoryOptions.mockResolvedValue([]);
  }
  const tree = await WorkspaceAreaPageView({ page, searchParams, workspaceSlug: "northwind" });
  const all = elements(tree);
  const names = all
    .map(({ type }) =>
      typeof type === "function" ? (type as { displayName?: string }).displayName : undefined,
    )
    .filter((name): name is string => Boolean(name));
  const find = (stub: unknown) => all.find(({ type }) => type === stub);
  return { ...loaded, all, find, names };
}

describe("WorkspaceAreaPageView", () => {
  it.each([
    ["general", "workspace"],
    ["members", "workspace"],
    ["factories", "workspace"],
    ["integrations", "integrations"],
    ["access", "workspace"],
    ["usage", "usage"],
  ] as const)("loads %s through the %s data scope", async (page, scope) => {
    await view(page, "owner");
    expect(mocked.loadSettingsPageData).toHaveBeenLastCalledWith("northwind", scope);
  });

  it.each(["owner", "admin", "member"] as const)(
    "shows General's identity, bot model and danger sections to a %s",
    async (role) => {
      const { find, initialData, names } = await view("general", role);
      expect(names).toEqual(
        expect.arrayContaining([
          "WorkspaceAreaNavigation",
          "WorkspaceIdentityIsland",
          "WorkspaceBotModelSection",
          "DangerActionsIsland",
        ]),
      );
      // The section reads the role from its route, so every member sees it.
      expect(find(mocked.WorkspaceBotModelSection)?.props).toEqual({ workspaceId: "workspace-1" });
      expect(find(mocked.WorkspaceIdentityIsland)?.props).toEqual({ initialData });
      expect(find(mocked.DangerActionsIsland)?.props).toEqual({ initialData });
    },
  );

  it("passes members the same roster and invitation promises as Settings", async () => {
    const { data, find, initialData } = await view("members", "member");
    expect(find(mocked.WorkspaceMemberSettings)?.props).toEqual({
      initialData,
      invitations: data.workspaceInvitations,
      setup: data.setupData,
    });
  });

  it("forwards ?manageFactory= for an active factory to its Access page, as Settings does", async () => {
    const id = "56800000-0000-4000-8000-00000000000b";
    mocked.loadWorkspaceFactoryOptions.mockResolvedValue([
      { canManage: true, id, isDefault: false, name: "Mobile", status: "active" },
    ]);
    await expect(view("factories", "admin", { manageFactory: id.toUpperCase() })).rejects.toThrow(
      `redirect:/w/northwind/governance?factory=${id}#factory-members`,
    );
  });

  it("passes the factory list the viewer's management role and requested factory", async () => {
    const factories = pending();
    // An archived (or unknown) factory is not forwarded: its restore panel stays in the list.
    mocked.loadWorkspaceFactoryOptions.mockReset();
    mocked.loadWorkspaceFactoryOptions.mockResolvedValueOnce([]).mockReturnValue(factories);
    const manageFactory = "56800000-0000-4000-8000-00000000000A";
    const member = await view("factories", "member", { factory: "f-1", manageFactory });
    expect(member.find(mocked.WorkspaceFactoriesSection)?.props).toMatchObject({
      canManage: false,
      factories,
      requestedManagement: manageFactory.toLowerCase(),
      requestedSetup: "f-1",
    });
    const admin = await view("factories", "admin", { manageFactory: "not-a-uuid" });
    expect(admin.find(mocked.WorkspaceFactoriesSection)?.props).toMatchObject({
      canManage: true,
      requestedManagement: undefined,
    });
  });

  it.each(["owner", "admin", "member"] as const)(
    "shows a %s the workspace-wide integrations with the active default factory",
    async (role) => {
      const options = [
        { canManage: true, id: "f-archived", isDefault: true, name: "Old", status: "archived" },
        { canManage: true, id: "f-2", isDefault: false, name: "Support", status: "active" },
        { canManage: true, id: "f-1", isDefault: true, name: "Product", status: "active" },
      ];
      mocked.loadWorkspaceFactoryOptions.mockResolvedValue(options);
      const { data, find, initialData, names } = await view("integrations", role, {
        factory: "f-2",
        github: "connected",
        reason: "repositories_unsynced",
      });
      const props = find(mocked.WorkspaceIntegrationsSections)?.props;
      expect(props).toMatchObject({
        githubReason: "repositories_unsynced",
        githubStatus: "connected",
        initialData,
        setupData: data.setupData,
      });
      // The interim editors are the default factory's, whatever `?factory=` the link carried.
      await expect(props?.defaultFactory).resolves.toEqual(options[2]);
      // Linear stage routing moved to Factory → Connectors; nothing per-factory is passed in.
      expect(Object.keys(props ?? {}).sort()).toEqual(
        [
          "defaultFactory",
          "githubLinkExisting",
          "githubReason",
          "githubStatus",
          "initialData",
          "setupData",
        ].sort(),
      );
      // The "Link it" picker decides on the server whether to offer itself.
      expect(props?.githubLinkExisting).toMatchObject({
        props: {
          canManage: initialData.canManage,
          github: initialData.github,
          source: "settings",
          workspaceId: initialData.workspace.id,
        },
      });
      expect(names).not.toContain("WorkspaceUsageSections");
    },
  );

  it("still renders integrations when the factory list fails to load", async () => {
    mocked.loadWorkspaceFactoryOptions.mockRejectedValue(new Error("down"));
    const { find } = await view("integrations", "owner");
    await expect(
      find(mocked.WorkspaceIntegrationsSections)?.props.defaultFactory,
    ).resolves.toBeUndefined();
  });

  it.each(["owner", "admin"] as const)("shows OAuth clients to a %s", async (role) => {
    const grant = "56800000-0000-4000-8000-000000000001";
    const { find } = await view("access", role, { afterOAuthGrant: grant, afterOAuthClient: "x" });
    expect(find(mocked.WorkspaceOAuthClients)?.props).toEqual({
      afterOAuthClient: undefined,
      afterOAuthGrant: grant,
      workspaceSlug: "northwind",
    });
  });

  it("keeps OAuth clients from a member", async () => {
    const { all, names } = await view("access", "member");
    expect(names).not.toContain("WorkspaceOAuthClients");
    expect(all.some(({ props }) => props.anchorId === "workspace-managers-only")).toBe(true);
  });

  it.each(["owner", "admin", "member"] as const)(
    "gives a %s the workspace usage sections, which gate exports by role themselves",
    async (role) => {
      const { data, find, initialData } = await view("usage", role, { factory: "f-1" });
      // Retention is per factory on Factory → Policies, so Usage takes no factory.
      expect(find(mocked.WorkspaceUsageSections)?.props).toEqual({
        initialData,
        usage: data.usage,
      });
    },
  );
});
