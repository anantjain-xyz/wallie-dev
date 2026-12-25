import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import AutomationsPage from "./page";

const id = (n: number) => `69a90000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const mocks = vi.hoisted(() => ({ factories: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => "/w/paper/automations",
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => mocks.factories(),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: id(1), slug: "paper" },
  }),
}));
// Every rule a link names is gone.
vi.mock("@/lib/factory-automations/service", () => ({
  listFactoryAutomations: async () => ({ automations: [], nextCursor: null }),
  readAutomationAdmissionControl: async () => null,
  readFactoryAutomation: async () => null,
}));

describe("Automations page", () => {
  // Fix: 42b07149 (#945)
  it("leads from every unavailable automation or revision back to the same factory and list page", async () => {
    const uuid = fc.uuid();
    const optional = fc.option(uuid, { nil: undefined });
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(uuid, { maxLength: 4, minLength: 1 }),
        fc.nat(),
        fc.record({ afterId: optional, automation: uuid, revision: optional }),
        async (factories, pick, link) => {
          mocks.factories.mockReturnValue(
            factories.map((id, n) => ({
              canManage: true,
              id,
              isDefault: n === 0,
              name: `Factory ${n}`,
              status: "active",
            })),
          );
          const factory = factories[pick % factories.length]!;
          const page = await AutomationsPage({
            params: Promise.resolve({ workspaceSlug: "paper" }),
            searchParams: Promise.resolve({ ...link, factory }),
          });
          const html = await new Response(await renderToReadableStream(page)).text();
          expect(html).toContain("Automation or revision unavailable");
          const [, href] = /<a [^>]*href="([^"]+)"[^>]*>(?:(?!<\/a>).)*Back to automations/.exec(
            html,
          )!;
          const back = new URL(href!.replaceAll("&amp;", "&"), "https://wallie.test");
          expect(back.pathname).toBe("/w/paper/automations");
          expect(Object.fromEntries(back.searchParams)).toEqual({
            factory,
            ...(link.afterId ? { afterId: link.afterId } : {}),
          });
        },
      ),
      { numRuns: 60 },
    );
  });
});
