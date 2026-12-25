import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import WorkflowsPage from "./page";

const mocks = vi.hoisted(() => ({ baseDefinition: vi.fn(), revision: vi.fn() }));
const factoryId = "119a0000-0000-4000-8000-000000000001";
const factory = {
  id: factoryId,
  name: "Paper",
  isDefault: true,
  status: "active" as const,
  canManage: true,
};
/** The live default pipeline, which the published release may no longer match. */
const livePipeline: Record<string, unknown> = {
  pipelines: { id: "pipeline" },
  pipeline_stages: [{ name: "Plan" }, { name: "Build" }],
};

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/components/app-shell/workspace-factory-page.server", () => ({
  scopeFactoryIndex: (Page: unknown) => Page,
}));
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/factory-workflows/create-workflow-form", () => ({
  CreateWorkflowDialog: () => null,
}));
vi.mock("@/features/factory-workflows/authoring-page-data", () => ({
  loadWorkflowAuthoringScope: async () => ({
    currentMember: { role: "owner" },
    factories: [factory],
    factory,
    supabase: {
      from: (table: string) => {
        const result = Promise.resolve({ data: livePipeline[table], error: null });
        const query: Record<string, unknown> = { then: result.then.bind(result) };
        for (const method of ["select", "eq", "is", "order", "maybeSingle"])
          query[method] = () => query;
        return query;
      },
    },
    workspaceId: "119a0000-0000-4000-8000-000000000002",
  }),
}));
vi.mock("@/features/workspaces/workspace-layout-data", () => ({
  loadWorkspaceLayoutContext: async () => ({ onboarding: null }),
}));
vi.mock("@/features/onboarding/resume", () => ({ shouldShowOnboardingResumeCta: () => false }));
vi.mock("@/lib/factory-workflows/directory", async (original) => ({
  ...(await original<typeof import("@/lib/factory-workflows/directory")>()),
  loadWorkflowDirectory: async () => ({
    baseDefinition: mocks.baseDefinition(),
    cursorUnavailable: false,
    workflows: [],
  }),
}));
vi.mock("@/lib/factory-workflows/directory-notes", () => ({
  loadWorkflowDirectoryCardNotes: async () => new Map(),
}));
vi.mock("@/lib/factory-workflows/reference-catalog", () => ({
  loadWorkflowTemplatePrerequisites: async () => ({ state: "no-definition" }),
}));
vi.mock("@/lib/factory-definitions/storage", async (original) => ({
  ...(await original<typeof import("@/lib/factory-definitions/storage")>()),
  selectStoredFactoryDefinition: mocks.revision,
}));
vi.mock("@/lib/factory-definitions/stored-definition", () => ({
  readVerifiedFactoryDefinition: (definition: string) =>
    definition ? (JSON.parse(definition) as unknown) : null,
}));

async function visit() {
  const page = await WorkflowsPage({
    params: Promise.resolve({ workspaceSlug: "paper" }),
    searchParams: Promise.resolve({ factory: factoryId }),
  });
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(page, {
    onError: (error) => void errors.push(error),
  });
  await stream.allReady;
  const html = await new Response(stream).text();
  expect(errors).toEqual([]);
  return html.replace(/<!-- -->/gu, "");
}

describe("Workflows page default workflow", () => {
  beforeEach(() => {
    mocks.baseDefinition.mockReturnValue({ revisionId: "revision" });
  });

  it("names the published release's stages, not the live pipeline's", async () => {
    mocks.revision.mockResolvedValue({
      data: { definition_json: JSON.stringify({ stages: [{ name: "Spec" }, { name: "Ship" }] }) },
      error: null,
    });
    const html = await visit();
    expect(html).toContain("Spec → Ship · Each stage waits for approval");
    expect(html).not.toContain("Plan → Build");
  });

  it.each([
    ["fails", () => mocks.revision.mockResolvedValue({ data: null, error: { code: "57014" } })],
    ["throws", () => mocks.revision.mockRejectedValue(new Error("fetch failed"))],
    [
      "cannot be verified",
      () => mocks.revision.mockResolvedValue({ data: { definition_json: "" }, error: null }),
    ],
  ])("says the published stages are unavailable when the release read %s", async (_case, fail) => {
    fail();
    const html = await visit();
    expect(html).toContain("Couldn’t load the published stages");
    expect(html).not.toContain("Plan → Build");
    expect(html).not.toContain("Stages not configured");
  });

  it("claims no stages before the first release", async () => {
    mocks.baseDefinition.mockReturnValue(null);
    const html = await visit();
    expect(html).toContain("Sessions can’t start until this factory publishes");
    expect(html).not.toContain("published stages");
  });
});
