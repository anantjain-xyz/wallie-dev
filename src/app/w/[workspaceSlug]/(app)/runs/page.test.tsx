import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import RunsPage from "./page";

const { routeScope, readRuns } = vi.hoisted(() => ({ routeScope: vi.fn(), readRuns: vi.fn() }));
vi.mock("@/components/app-shell/workspace-scope.server", () => ({
  loadWorkspaceRouteForward: async () => null,
  loadWorkspaceRouteScope: routeScope,
}));
vi.mock("@/components/app-shell/workspace-scope-context", () => ({
  WorkspaceScopeHandoff: () => null,
}));
vi.mock("@/features/factories/browse-scope-revalidation", () => ({
  BrowseScopeRevalidation: () => null,
}));
vi.mock("@/features/factories/factory-selector", () => ({
  FactorySelector: () => <button>Factory</button>,
}));
vi.mock("@/features/wallie/runs-list-data", () => ({ loadRunsListData: readRuns }));
vi.mock("@/features/wallie/runs-list", () => ({ RunsList: () => <p>Run list</p> }));

const snapshot: WorkspaceScopeSnapshot = {
  scope: { kind: "all" },
  workspaceId: "workspace",
  viewerId: "viewer",
  picker: "header",
  locationKey: "runs",
  factories: [],
};

async function renderRuns(search = {}) {
  return renderToStaticMarkup(
    await RunsPage({
      params: Promise.resolve({ workspaceSlug: "paper-studio" }),
      searchParams: Promise.resolve(search),
    }),
  );
}

beforeEach(() => {
  routeScope.mockReset();
  readRuns.mockReset();
});

it("does not read runs or offer sessions when the active catalog is empty", async () => {
  routeScope.mockResolvedValue(snapshot);
  const html = await renderRuns({ factory: "all", status: "error" });
  expect(html).toContain("No active factories available to you");
  expect(html).toContain("Ask a workspace admin to check setup or access.");
  expect(html).not.toMatch(/View sessions|No (matching runs|runs yet)/);
  expect(readRuns).not.toHaveBeenCalled();
});

it("only offers Settings management when the scope supplies that authorized path", async () => {
  const manageFactoriesHref = "/w/paper-studio/settings/factories";
  routeScope.mockResolvedValue({ ...snapshot, manageFactoriesHref });
  const html = await renderRuns();
  expect(html).toContain(`href="${manageFactoriesHref}"`);
  expect(html).not.toContain("Ask a workspace admin");
  expect(readRuns).not.toHaveBeenCalled();
});

it("does not substitute aggregate runs for an explicit unavailable factory", async () => {
  const factories = [{ id: "paper", status: "active", name: "Paper", slug: "paper" }];
  routeScope.mockResolvedValue({ ...snapshot, factories, scope: { kind: "unavailable" } });
  const html = await renderRuns({ factory: "unavailable" });
  expect(html).toContain("Choose another factory.");
  expect(html).toContain("<button>Factory</button>");
  expect(html).not.toContain("View accessible sessions");
  expect(readRuns).not.toHaveBeenCalled();

  routeScope.mockResolvedValue({ ...snapshot, factories });
  expect(await renderRuns({ factory: "all", status: "error" })).toContain("Run list");
  expect(readRuns).toHaveBeenCalledExactlyOnceWith(
    "paper-studio",
    { status: "error" },
    factories,
    undefined,
  );
});
