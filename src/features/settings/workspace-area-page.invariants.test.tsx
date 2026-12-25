import fc from "fast-check";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceAreaPageView } from "@/features/settings/workspace-area-page";

const mocks = vi.hoisted(() => ({ canManage: true, factories: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  usePathname: () => "/w/acme/workspace",
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: () => mocks.factories(),
}));
vi.mock("@/features/settings/data", () => ({
  loadSettingsPageData: async () => ({
    initialData: Promise.resolve({
      canManage: mocks.canManage,
      currentMember: { id: "member-1", role: mocks.canManage ? "owner" : "member" },
      github: { installation: null, repositories: [] },
      workspace: { id: "workspace-1", name: "Acme", slug: "acme" },
    }),
    setupData: Promise.resolve(null),
  }),
}));
vi.mock("@/features/settings/islands/workspace-islands", () => ({}));
vi.mock("@/features/settings/workspace-member-settings", () => ({}));
vi.mock("@/features/settings/workspace-oauth-clients", () => ({}));
vi.mock("@/features/settings/workspace-bot-model-section-lazy", () => ({}));
vi.mock("@/features/github/github-link-existing-form", () => ({ GitHubLinkExisting: () => null }));
vi.mock("@/features/settings/create-factory-dialog", () => ({
  CreateFactoryDialog: () => <p>Create a factory</p>,
}));
vi.mock("@/features/settings/workspace-factory-management", () => ({}));
vi.mock("@/features/settings/workspace-area-navigation", () => ({
  WORKSPACE_AREA_SECTIONS_ID: "workspace-sections",
  WorkspaceAreaNavigation: ({ children }: { children: ReactNode }) => children,
}));
// The real section waits for the default factory only to name it and link to it.
vi.mock("@/features/settings/settings-shared-sections", () => ({
  categorySectionsClass: "",
  WorkspaceIntegrationsSections: async ({
    defaultFactory,
  }: {
    defaultFactory: Promise<{ name: string } | undefined>;
  }) => <p>GitHub, Linear and sandboxes {(await defaultFactory)?.name}</p>,
}));

const failure = fc.oneof(
  fc.string().map((message) => new Error(message)),
  fc.constantFrom(new TypeError("fetch failed"), { code: "57014" }, null, "timeout"),
);

describe("a Workspace page whose factory lookup fails", () => {
  // Fix: f789017e (#871)
  it.each([
    ["factories", "Create a factory"],
    ["integrations", "GitHub, Linear and sandboxes"],
  ] as const)("%s still shows its own controls, whatever the failure", async (page, controls) => {
    await fc.assert(
      fc.asyncProperty(
        failure,
        fc.option(fc.uuid(), { nil: undefined }),
        fc.boolean(),
        async (error, manageFactory, late) => {
          mocks.factories.mockImplementation(async () => {
            if (late) await Promise.resolve();
            throw error;
          });
          const problems: unknown[] = [];
          const html = await WorkspaceAreaPageView({
            page,
            searchParams: { manageFactory },
            workspaceSlug: "acme",
          })
            .then((view) =>
              renderToReadableStream(view, { onError: (problem) => void problems.push(problem) }),
            )
            .then((stream) => new Response(stream).text())
            .catch((problem: unknown) => {
              problems.push(problem);
              return "";
            });
          expect(problems, "errors that replaced the page").toEqual([]);
          expect(html).toContain(controls);
        },
      ),
      {
        numRuns: 40,
        examples: [[new Error("down"), "56800000-0000-4000-8000-000000000001", true]],
      },
    );
  });
});
