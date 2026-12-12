import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { workspaceScopeLocationKey } from "@/components/app-shell/workspace-location";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mocks = vi.hoisted(() => ({
  connectorResources: vi.fn<(props: Record<string, unknown>) => string>(
    () => "Connector resources",
  ),
  factories: vi.fn(),
  frame: vi.fn<(props: Record<string, unknown>) => void>(),
  scopeHandoff: vi.fn<(props: Record<string, unknown>) => null>(() => null),
}));

// The client frame (switch, leave guard, stage routing) has its own tests.
vi.mock("@/features/factory-connectors/connectors-page-frame", () => ({
  FactoryConnectorsPageFrame: (props: { children: ReactNode }) => {
    mocks.frame(props);
    return props.children;
  },
}));
vi.mock("@/components/app-shell/workspace-scope-context", () => ({
  WorkspaceScopeHandoff: mocks.scopeHandoff,
}));
vi.mock("@/features/factories/factory-options-data", async () => {
  const { activeFactoryOptions } = await import("@/features/factories/factory-selection");
  return {
    loadWorkspaceFactoryOptions: mocks.factories,
    loadActiveWorkspaceFactoryOptions: async (slug: string) =>
      activeFactoryOptions(await mocks.factories(slug)),
  };
});
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/factory-connectors/resources-lazy", () => ({
  ConnectorResources: mocks.connectorResources,
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: () =>
    Promise.resolve({
      currentMember: { id: "member-id" },
      user: { id: "viewer-id" },
      workspace: { id: "workspace-id", slug: "tandem" },
    }),
}));

import ConnectorsPage from "./page";

const mobile = {
  id: "029d7bb8-d497-4ad1-b085-d3264e568faf",
  name: "Mobile app",
  isDefault: false,
  canManage: true,
  status: "active",
} satisfies FactorySelectionOption;
const platform = {
  id: "a111c1ae-9dcf-4f8d-8b45-eb537dbe782a",
  name: "Platform",
  isDefault: true,
  canManage: false,
  status: "active",
} satisfies FactorySelectionOption;
const archived = {
  ...mobile,
  id: "5d0b8c5e-6a43-4a0d-9b8f-6c7fd7b44e1f",
  name: "Retired",
  status: "archived",
} satisfies FactorySelectionOption;

async function renderPage(query: Record<string, string | undefined>) {
  const page = await ConnectorsPage({
    params: Promise.resolve({ workspaceSlug: "tandem" }),
    searchParams: Promise.resolve(query),
  });
  return new Response(await renderToReadableStream(page as ReactNode)).text();
}

describe("Factory → Connectors page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.factories.mockResolvedValue([platform, mobile, archived]);
  });

  it("shows a manager the scoped factory's connector resources with a link to its automations", async () => {
    const html = await renderPage({ factory: mobile.id, connector: "slack" });

    expect(mocks.scopeHandoff).toHaveBeenCalledWith(
      {
        snapshot: expect.objectContaining({
          locationKey: workspaceScopeLocationKey("/w/tandem/connectors", mobile.id),
          picker: "guarded",
          resetParams: ["connector", "slackResult"],
          scope: { kind: "factory", factory: mobile },
        }),
      },
      undefined,
    );
    expect(mocks.connectorResources).toHaveBeenCalledWith(
      expect.objectContaining({
        factoryId: mobile.id,
        factoryName: "Mobile app",
        workspaceId: "workspace-id",
        workspaceSlug: "tandem",
      }),
      undefined,
    );
    expect(html).toContain("Connector resources");
    expect(html).toContain(`href="/w/tandem/settings/automations?factory=${mobile.id}"`);
    expect(html).toContain("Manage automations for <!-- -->Mobile app");
    expect(mocks.frame).toHaveBeenCalledWith(
      expect.objectContaining({
        factoryId: mobile.id,
        factoryName: "Mobile app",
        factorySelection: {
          factories: [platform, mobile],
          resetParams: ["connector", "slackResult"],
          selectedValue: mobile.id,
        },
        workspaceId: "workspace-id",
      }),
    );
  });

  it("tells other members who manages connectors and where to link their Slack account", async () => {
    const html = await renderPage({ factory: platform.id });

    expect(mocks.connectorResources).not.toHaveBeenCalled();
    expect(html).toContain("Factory managers manage connectors");
    expect(html).toContain('href="/w/tandem/settings?category=personal#slack-account"');
    // Stage routing shows to every member; its API decides who may save, as in Settings.
    expect(mocks.frame).toHaveBeenCalledWith(
      expect.objectContaining({ factoryId: platform.id, factoryName: "Platform" }),
    );
  });

  it("does not open connectors for an archived or unknown factory", async () => {
    for (const factory of [archived.id, "unknown"]) {
      await renderPage({ factory });
      expect(mocks.scopeHandoff).toHaveBeenLastCalledWith(
        { snapshot: expect.objectContaining({ scope: { kind: "unavailable" } }) },
        undefined,
      );
    }
    expect(mocks.connectorResources).not.toHaveBeenCalled();
    expect(mocks.frame).not.toHaveBeenCalled();
  });
});
