import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SessionsRoutePage from "@/app/w/[workspaceSlug]/(app)/sessions/page";
import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mocked = vi.hoisted(() => ({
  context: vi.fn(),
  factories: vi.fn(),
  handoff: vi.fn<(props: { snapshot: WorkspaceScopeSnapshot }) => null>(() => null),
  load: vi.fn(),
  page: vi.fn(),
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: mocked.factories,
}));
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/factories/browse-scope-revalidation", () => ({
  BrowseScopeRevalidation: () => null,
}));
vi.mock("@/components/app-shell/workspace-scope-context", () => ({
  WorkspaceScopeHandoff: mocked.handoff,
}));
vi.mock("@/features/sessions/list/data", () => ({ loadSessionListPageData: mocked.load }));
vi.mock("@/features/sessions/list/sessions-page", () => ({ SessionsPage: mocked.page }));
vi.mock("@/features/workspaces/authenticated-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: mocked.context,
}));

const payments: FactorySelectionOption = {
  id: "payments-id",
  isDefault: false,
  name: "Payments",
  status: "active",
};
const defaultFactory: FactorySelectionOption = {
  id: "default-id",
  isDefault: true,
  name: "Default factory",
  status: "active",
};

async function renderRoute(factory?: string | string[]) {
  return renderToStaticMarkup(
    await SessionsRoutePage({
      params: Promise.resolve({ workspaceSlug: "acme" }),
      searchParams: Promise.resolve({ factory, q: "#42" }),
    }),
  );
}

describe("Sessions ledger factory selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.context.mockResolvedValue({
      currentMember: { kind: "human", is_active: true, role: "member" },
      user: { id: "viewer-id" },
      workspace: { id: "workspace-id", slug: "acme" },
    });
    mocked.load.mockResolvedValue({});
    mocked.page.mockImplementation(({ factorySelector }: { factorySelector: ReactNode }) => (
      <>
        {factorySelector}
        <p>Ledger results</p>
      </>
    ));
  });

  it.each(["owner", "admin"])(
    "hands off the directory link for a workspace %s without rendering it in the List",
    async (role) => {
      mocked.context.mockResolvedValue({
        currentMember: { kind: "human", is_active: true, role },
        user: { id: "viewer-id" },
        workspace: { id: "workspace-id", slug: "acme" },
      });
      mocked.factories.mockResolvedValue([defaultFactory]);
      const html = await renderRoute();
      expect(html).not.toContain("Manage factories");
      expect(mocked.handoff.mock.calls[0]?.[0]).toMatchObject({
        snapshot: {
          manageFactoriesHref: "/w/acme/settings?category=workspace#factories",
          viewerId: "viewer-id",
          workspaceId: "workspace-id",
        },
      });
    },
  );

  it("does not show workspace factory management to a factory-only manager", async () => {
    mocked.factories.mockResolvedValue([{ ...payments, canManage: true }]);
    expect(await renderRoute(payments.id)).not.toContain("Manage factories");
    expect(mocked.handoff.mock.calls[0]?.[0]).not.toHaveProperty("snapshot.manageFactoriesHref");
  });

  it("prefers an accessible active default and allows the unscoped preferences", async () => {
    mocked.factories.mockResolvedValue([payments, defaultFactory]);
    await renderRoute();
    expect(mocked.load).toHaveBeenCalledWith("acme", { factory: undefined, q: "#42" }, [
      defaultFactory,
    ]);
    expect(mocked.page.mock.calls[0]?.[0]).toMatchObject({
      factoryId: defaultFactory.id,
      factoryQuery: undefined,
      showCreationOnboarding: true,
    });
  });

  it("recovers to the first accessible active factory when the default is inaccessible", async () => {
    mocked.factories.mockResolvedValue([payments, { ...payments, id: "other", name: "Shipping" }]);
    expect(await renderRoute()).toContain("Ledger results");
    expect(mocked.load).toHaveBeenCalledWith("acme", { factory: payments.id, q: "#42" }, [
      payments,
    ]);
    expect(mocked.page.mock.calls[0]?.[0]).toMatchObject({
      factoryName: "Payments",
      factoryQuery: payments.id,
      readOnly: false,
      showCreationOnboarding: false,
    });
  });

  it("uses an empty read-only aggregate when only archived factories remain", async () => {
    mocked.factories.mockResolvedValue([{ ...defaultFactory, status: "archived" }]);
    await renderRoute();
    expect(mocked.load).toHaveBeenCalledWith("acme", { factory: "all", q: "#42" }, []);
    expect(mocked.page.mock.calls[0]?.[0]).toMatchObject({
      emptyFactoryScope: {},
      factoryQuery: "all",
      readOnly: true,
    });
  });

  it("rejects an explicit archived factory without loading the active default", async () => {
    mocked.factories.mockResolvedValue([{ ...payments, status: "archived" }, defaultFactory]);
    const html = await renderRoute("PAYMENTS-ID");
    expect(html).toContain("Factory unavailable");
    expect(html).not.toContain("Payments");
    expect(mocked.load).not.toHaveBeenCalled();
  });

  it.each([{ factory: "restricted-id" }, { factory: ["payments-id", "restricted-id"] }])(
    "does not widen an inaccessible or ambiguous explicit selection ($factory)",
    async ({ factory }) => {
      mocked.factories.mockResolvedValue([payments]);
      const html = await renderRoute(factory);
      expect(html).toContain("Factory unavailable");
      expect(html).toContain("View sessions across active factories");
      expect(html).not.toContain("restricted-id");
      expect(mocked.load).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "all"])(
    "loads an empty scope rather than a recovery loop when there are no active factories (%j)",
    async (factory) => {
      mocked.factories.mockResolvedValue([]);
      const html = await renderRoute(factory);
      expect(html).toContain("Ledger results");
      expect(html).not.toContain("Factory unavailable");
      expect(html).not.toContain("View sessions across active factories");
      expect(mocked.load).toHaveBeenCalledWith("acme", { factory: "all", q: "#42" }, []);
    },
  );
});
