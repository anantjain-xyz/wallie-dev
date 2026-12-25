import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import {
  matchWorkspaceLocation,
  resolveWorkspaceScope,
  resolveWorkspaceScopeHint,
  restoreWorkspaceScope,
  WORKSPACE_SCOPE_HINT,
  workspaceLocationForRoute,
  workspaceScopeHref,
  workspaceScopeOptions,
  type WorkspaceLocationQuery,
  type WorkspaceRoute,
} from "@/components/app-shell/workspace-location";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const slug = "acme";
/** What a viewer needs to open each page: nothing, any active factory, or one they manage. */
const access: Record<WorkspaceRoute, "global" | "managed" | "open"> = {
  agents: "open",
  analytics: "open",
  automations: "managed",
  benchmarks: "open",
  board: "open",
  bots: "global",
  connectors: "open",
  context: "managed",
  definition: "open",
  factory: "open",
  failures: "open",
  governance: "managed",
  improvements: "open",
  inbox: "open",
  memory: "managed",
  policies: "open",
  runs: "open",
  scorers: "open",
  sessions: "open",
  settings: "global",
  workflows: "managed",
  workspace: "global",
};
const routes = Object.keys(access) as WorkspaceRoute[];
const scopedRoutes = routes.filter((route) => access[route] !== "global");

const catalog: fc.Arbitrary<FactorySelectionOption[]> = fc
  .uniqueArray(fc.uuid(), { maxLength: 5 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id, index) =>
        fc.record({
          canManage: fc.boolean(),
          id: fc.constant(id),
          isDefault: fc.constant(index === 0),
          name: fc.constant(`Factory ${index}`),
          status: fc.constantFrom("active" as const, "archived" as const),
        }),
      ),
    ),
  );

const usable = (route: WorkspaceRoute, factory: FactorySelectionOption) =>
  factory.status === "active" && (access[route] !== "managed" || factory.canManage === true);

describe("workspace location", () => {
  // Fix: eca37af3 (#922)
  it("offers on every page exactly the active factories, and only the managed ones where managing is required", () => {
    fc.assert(
      fc.property(catalog, (factories) => {
        for (const route of routes) {
          const location = workspaceLocationForRoute(route, slug);
          expect(workspaceScopeOptions(location, factories), route).toEqual(
            factories.filter((factory) => usable(route, factory)),
          );
        }
      }),
      { includeErrorInReport: true, numRuns: 60 },
    );
  });

  // Fix: 7b646153 (#1205)
  it("links a remembered scope to its canonical address unless only the server can check it", () => {
    const remembered = fc.oneof(fc.constant("all"), fc.nat({ max: 4 }), fc.uuid());
    fc.assert(
      fc.property(catalog, remembered, (factories, choice) => {
        const value = typeof choice === "number" ? (factories[choice]?.id ?? "all") : choice;
        const known = factories.find(({ id }) => id === value);
        const scope = restoreWorkspaceScope(value, factories);
        for (const route of scopedRoutes) {
          const href = workspaceScopeHref(route, slug, scope, true);
          const { pathname, searchParams } = new URL(href, "https://wallie.test");
          const location = matchWorkspaceLocation(pathname, slug)!;
          expect(location.route).toBe(route);

          if (value === "all" || (known && usable(route, known))) {
            expect(Object.fromEntries(searchParams), route).toEqual({ factory: value });
            // The server opens the page at this address without sending the browser on.
            const search: WorkspaceLocationQuery = Object.fromEntries(searchParams);
            expect(resolveWorkspaceScopeHint(location, search, factories)).toBeNull();
            const opened = resolveWorkspaceScope(location, factories, searchParams.get("factory")!);
            if (known) expect(opened).toEqual({ factory: known, kind: "factory" });
            else expect(["all", "pick"]).toContain(opened.kind);
          } else {
            expect(Object.fromEntries(searchParams), route).toEqual({
              [WORKSPACE_SCOPE_HINT]: value,
            });
          }
        }
      }),
      { includeErrorInReport: true, numRuns: 60 },
    );
  });

  // Fix: 651fc967 (#1199)
  it("never gives a page the name of a sidebar destination, for any viewer on any page", () => {
    fc.assert(
      fc.property(catalog, fc.boolean(), (factories, canManageDefinition) => {
        for (const route of routes) {
          const { drawer, rail, sidebar, tabs } = getGroupedWorkspaceNavigation({
            canManageDefinition,
            factories,
            pathname: workspaceLocationForRoute(route, slug).indexPath,
            scope: { kind: "all" },
            workspaceSlug: slug,
          });
          const destinations: string[] = sidebar.map(({ label }) => label);
          expect(new Set(destinations).size).toBe(destinations.length);
          for (const [id, groups] of [...Object.entries(drawer), ...Object.entries(rail)]) {
            const pages = groups.flatMap(({ items }) => items.map(({ label }) => label));
            expect(new Set(pages).size, id).toBe(pages.length);
            expect(
              pages.filter((label) => destinations.includes(label)),
              id,
            ).toEqual([]);
          }
          expect(
            tabs.map(({ label }) => label).filter((label) => destinations.includes(label)),
          ).toEqual([]);
        }
      }),
      { includeErrorInReport: true, numRuns: 20 },
    );
  });
});
