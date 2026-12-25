// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceRoute, WorkspaceScope } from "@/components/app-shell/workspace-location";
import { WorkspaceScopeRequired } from "@/components/app-shell/workspace-scope-required";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/agents",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(cleanup);

/** Every page that needs one factory, and whether its viewer must manage that factory. */
const pages: Partial<Record<WorkspaceRoute, boolean>> = {
  agents: false,
  analytics: false,
  automations: true,
  benchmarks: false,
  connectors: false,
  context: true,
  definition: false,
  factory: false,
  failures: false,
  governance: true,
  improvements: false,
  memory: true,
  policies: false,
  scorers: false,
  workflows: true,
};
const factory = (status: "active" | "archived", canManage: boolean): FactorySelectionOption => ({
  canManage,
  id: `${status}-${canManage}`,
  isDefault: false,
  name: `${status} factory`,
  status,
});
const catalogs = {
  "an archived factory": [factory("archived", true)],
  "an unmanaged active factory": [factory("active", false)],
  "no factory": [],
  "a managed active factory": [factory("active", true)],
};
const scopes: WorkspaceScope[] = [{ kind: "pick" }, { kind: "unavailable" }, { kind: "all" }];
const manageLinks = [undefined, "/w/acme/workspace/factories"];

describe("page that needs a factory", () => {
  // Fix: 749d011e (#933)
  it("links a viewer who may manage factories to them, and never tells that viewer to ask for access, when no factory fits", () => {
    let withoutChoice = 0;
    for (const [route, managed] of Object.entries(pages) as [WorkspaceRoute, boolean][])
      for (const [name, factories] of Object.entries(catalogs))
        for (const scope of scopes)
          for (const manageFactoriesHref of manageLinks) {
            const choices = factories.filter(
              ({ canManage, status }) => status === "active" && (canManage || !managed),
            );
            if (choices.length > 0) continue;
            withoutChoice += 1;
            const { container, unmount } = render(
              <WorkspaceScopeRequired
                route={route}
                snapshot={{
                  factories,
                  locationKey: "key",
                  manageFactoriesHref,
                  picker: "header",
                  scope,
                  viewerId: "viewer",
                  workspaceId: "workspace",
                }}
                title="Agents"
                workspaceSlug="acme"
              />,
            );
            const about = `${route} with ${name}, ${scope.kind}`;
            const links = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
            const asks = /\bask\b|access/i.test(container.textContent);
            // Someone without the link has nothing to do here but ask.
            expect(links.includes("/w/acme/workspace/factories"), about).toBe(
              manageFactoriesHref !== undefined,
            );
            expect(asks, about).toBe(manageFactoriesHref === undefined);
            unmount();
          }
    expect(withoutChoice).toBeGreaterThan(100);
  });
});
