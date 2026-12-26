// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import BoardPage from "@/app/w/[workspaceSlug]/(app)/(pipeline)/page";
import AutomationsPage from "@/app/w/[workspaceSlug]/(app)/automations/page";
import InboxPage from "@/app/w/[workspaceSlug]/(app)/inbox/page";
import RunsPage from "@/app/w/[workspaceSlug]/(app)/runs/page";
import SessionsPage from "@/app/w/[workspaceSlug]/(app)/sessions/page";
import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import {
  WORKSPACE_SCOPE_HINT,
  workspaceLocationForRoute,
  type WorkspaceRoute,
} from "@/components/app-shell/workspace-location";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mocked = vi.hoisted(() => ({
  factories: [] as unknown[],
  redirect: vi.fn((href: string) => {
    throw new Error(`NEXT_REDIRECT ${href}`);
  }),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  redirect: mocked.redirect,
  useRouter: () => ({ push: vi.fn(), replace: mocked.replace }),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => mocked.factories,
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: { role: "owner" },
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "acme" },
  }),
}));

/** Pages that resolve the scope themselves instead of through `scopeFactoryIndex`. */
const ownPages: Partial<Record<WorkspaceRoute, typeof RunsPage>> = {
  automations: AutomationsPage,
  board: BoardPage,
  inbox: InboxPage,
  runs: RunsPage,
  sessions: SessionsPage,
};

/** Every page the factory menu scopes, and whether its viewer must manage that factory. */
const pages: Partial<Record<WorkspaceRoute, boolean>> = {
  agents: false,
  analytics: false,
  automations: true,
  benchmarks: false,
  board: false,
  connectors: false,
  context: true,
  definition: false,
  factory: false,
  failures: false,
  governance: true,
  improvements: false,
  inbox: false,
  memory: true,
  policies: false,
  runs: false,
  scorers: false,
  sessions: false,
  workflows: true,
};

const catalog: fc.Arbitrary<FactorySelectionOption[]> = fc
  .uniqueArray(fc.uuid(), { maxLength: 4 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          canManage: fc.boolean(),
          id: fc.constant(id),
          isDefault: fc.constant(false),
          name: fc.constant(id),
          status: fc.constantFrom("active" as const, "archived" as const),
        }),
      ),
    ),
  );

describe("factory page opened with a remembered factory", () => {
  // Fix: 7b646153 (#1205)
  it("draws its loading state while the browser moves to the canonical address, never a redirect from the page", async () => {
    const hint = fc.oneof(fc.constant("all"), fc.nat({ max: 3 }), fc.uuid());
    await fc.assert(
      fc.asyncProperty(
        catalog,
        hint,
        fc.dictionary(fc.constantFrom("q", "days", "tab"), fc.stringMatching(/^[a-z]{1,6}$/)),
        fc.boolean(),
        async (factories, choice, query, ownLoading) => {
          mocked.factories = factories;
          const value = typeof choice === "number" ? (factories[choice]?.id ?? "all") : choice;
          for (const [route, managed] of Object.entries(pages) as [WorkspaceRoute, boolean][]) {
            cleanup();
            mocked.replace.mockClear();
            mocked.redirect.mockClear();
            const Page = vi.fn(() => <p>The page</p>);
            const Index =
              ownPages[route] ??
              scopeFactoryIndex(Page, {
                loading: ownLoading ? () => <div role="status">Own loading</div> : undefined,
                route,
                title: "Reports",
              });
            const view = render(
              await Index({
                params: Promise.resolve({ workspaceSlug: "acme" }),
                searchParams: Promise.resolve({ ...query, [WORKSPACE_SCOPE_HINT]: value }),
              }),
            );

            expect(mocked.redirect, route).not.toHaveBeenCalled();
            expect(Page, route).not.toHaveBeenCalled();
            expect(view.getByRole("status")).toBeTruthy();
            const known = factories.find(({ id }) => id === value);
            const kept =
              value === "all" ||
              (known && (known.status === "archived" || known.canManage || !managed));
            expect(mocked.replace, route).toHaveBeenCalledOnce();
            const target = new URL(mocked.replace.mock.calls[0]![0], "https://wallie.test");
            expect(target.pathname).toBe(workspaceLocationForRoute(route, "acme").indexPath);
            expect(Object.fromEntries(target.searchParams), route).toEqual({
              ...query,
              ...(kept ? { factory: value } : {}),
            });
          }
        },
      ),
      { includeErrorInReport: true, numRuns: 20 },
    );
  });
});
