import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { workspaceFactoriesPath, workspaceSessionsPath } from "@/lib/routes";

import { FactoryUnavailable } from "./factory-unavailable";

const mocks = vi.hoisted(() => ({ factories: vi.fn() }));
vi.mock("./factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => mocks.factories(),
}));

describe("FactoryUnavailable invariants", () => {
  // Fix: b79340ba (#744)
  it("links to a working page whenever an active factory or factory management is open to the member", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            id: fc.uuid(),
            isDefault: fc.boolean(),
            name: fc.string(),
            status: fc.constantFrom("active", "archived"),
          }),
          { maxLength: 5 },
        ),
        fc.boolean(),
        fc.option(fc.string(), { nil: undefined }),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
        async (factories, canManage, description, workspaceSlug) => {
          mocks.factories.mockReturnValue(factories);
          const html = renderToStaticMarkup(
            await FactoryUnavailable({
              description,
              manageFactoriesHref: canManage ? workspaceFactoriesPath(workspaceSlug) : undefined,
              title: "Agents",
              workspaceSlug,
            }),
          );

          const links = [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map(([, href]) => href);
          const hasActive = factories.some(({ status }) => status === "active");
          expect(links).toEqual([
            ...(hasActive ? [workspaceSessionsPath(workspaceSlug, { factory: "all" })] : []),
            ...(canManage ? [workspaceFactoriesPath(workspaceSlug)] : []),
          ]);
        },
      ),
    );
  });
});
