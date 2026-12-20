import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  SettingsSections: vi.fn(() => null),
  loadSettingsPageData: vi.fn(),
  redirect: vi.fn((href: string) => {
    throw new Error(`NEXT_REDIRECT ${href}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocked.redirect }));
vi.mock("@/features/settings/data", () => ({
  loadSettingsPageData: mocked.loadSettingsPageData,
}));
vi.mock("@/features/settings/settings-server-shell", () => ({
  SettingsSections: mocked.SettingsSections,
}));

import SettingsPage from "./page";

function open(searchParams: Record<string, string | string[]>) {
  return SettingsPage({
    params: Promise.resolve({ workspaceSlug: "northwind" }),
    searchParams: Promise.resolve(searchParams),
  });
}

function links(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(links);
  if (!isValidElement<{ children?: ReactNode; href?: string }>(node)) return [];
  return [...(node.props.href ? [node.props.href] : []), ...links(node.props.children)];
}

describe("SettingsPage", () => {
  it("streams the member's personal sections and nothing from the workspace", async () => {
    const initialData = {
      canManage: true,
      currentMember: { id: "member-1", role: "owner" },
      github: { installation: null, repositories: [] },
      workspace: { id: "workspace-1", name: "Northwind", slug: "northwind" },
    };
    const workspaceProfile = new Promise<never>(() => undefined);
    const personalProviderContext = new Promise<never>(() => undefined);
    const pending = new Promise<never>(() => undefined);
    mocked.loadSettingsPageData.mockResolvedValue({
      initialData: Promise.resolve(initialData),
      personalProviderContext,
      setupData: pending,
      usage: pending,
      workspaceInvitations: pending,
      workspaceProfile,
    });

    const element = (await open({
      category: "personal",
      afterOAuthGrant: "56800000-0000-4000-8000-000000000001",
      oauthView: "history",
      provider: "cursor",
      slackResult: "linked",
    })) as ReactElement<Record<string, unknown>>;

    expect(mocked.loadSettingsPageData).toHaveBeenLastCalledWith("northwind", "personal");
    expect(element.type).toBe(mocked.SettingsSections);
    expect(Object.keys(element.props).sort()).toEqual([
      "archivedBots",
      "leaveWorkspace",
      "personalConnections",
      "personalProviderAccess",
      "personalSlack",
      "workspaceProfile",
    ]);
    expect(element.props).toMatchObject({
      archivedBots: { props: { title: "Archived bots", anchorId: "archived-bots" } },
      leaveWorkspace: {
        props: {
          isOwner: true,
          workspaceId: initialData.workspace.id,
          workspaceName: "Northwind",
          workspaceSlug: "northwind",
        },
      },
      personalConnections: {
        props: {
          afterOAuthGrant: "56800000-0000-4000-8000-000000000001",
          history: true,
          workspaceSlug: "northwind",
        },
      },
      personalSlack: {
        props: {
          slackResult: "linked",
          workspaceId: initialData.workspace.id,
          workspaceSlug: "northwind",
        },
      },
      personalProviderAccess: {
        props: {
          canManageWorkspace: true,
          context: personalProviderContext,
          requestedProvider: "cursor",
          workspaceId: initialData.workspace.id,
          workspaceSlug: "northwind",
        },
      },
      workspaceProfile,
    });
  });

  it("sends an old Factory connectors return to Factory → Connectors before loading Settings", async () => {
    mocked.loadSettingsPageData.mockClear();
    const factory = "56800000-0000-4000-8000-000000000002";

    await expect(
      open({ category: "integrations", factory, connector: "slack", slackResult: "installed" }),
    ).rejects.toThrow("NEXT_REDIRECT");

    expect(mocked.redirect).toHaveBeenCalledWith(
      `/w/northwind/connectors?factory=${factory}&connector=slack&slackResult=installed`,
    );
    expect(mocked.loadSettingsPageData).not.toHaveBeenCalled();
  });

  it.each([
    [
      { category: "integrations", github: "connected" },
      "/w/northwind/workspace/integrations?github=connected",
    ],
    [{ category: "workspace" }, "/w/northwind/workspace"],
    [
      { category: "workspace", manageFactory: "56800000-0000-4000-8000-000000000003" },
      "/w/northwind/workspace/factories?manageFactory=56800000-0000-4000-8000-000000000003",
    ],
    [{ category: "advanced", factory: "f-1" }, "/w/northwind/workspace/usage"],
    [{ github: "installed" }, "/w/northwind/workspace/integrations?github=installed"],
  ])(
    "leaves an old %j link to the client forward, with a link to its new page",
    async (searchParams, href) => {
      mocked.loadSettingsPageData.mockClear();
      mocked.redirect.mockClear();

      const element = (await open(searchParams)) as ReactElement<{ children?: ReactNode }>;

      // The server never sees the `#anchor`, which can pick a more exact page, so it does not
      // redirect; the outline rail does once the hash is known.
      expect(mocked.redirect).not.toHaveBeenCalled();
      expect(mocked.loadSettingsPageData).not.toHaveBeenCalled();
      expect(links(element)).toEqual([href]);
    },
  );
});
