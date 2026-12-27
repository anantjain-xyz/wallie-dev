// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));
vi.mock("@/components/app-shell/workspace-scope-context", () => ({
  WorkspaceScopeHandoff: () => null,
}));
vi.mock("@/components/app-shell/workspace-scope.server", () => ({
  loadWorkspaceResourceScope: async () => ({ scope: { kind: "all" } }),
}));
vi.mock("@/features/factory-scorers/run-score-section", () => ({ RunScoreSection: () => null }));
vi.mock("@/features/wallie/artifact-evidence-inspector", () => ({
  ArtifactEvidenceInspector: () => null,
}));
vi.mock("@/features/wallie/run-inspector-data", () => ({
  loadRunInspectorData: io.run,
  runTranscriptCoverage: () => null,
}));

import RunInspectorPage from "@/app/w/[workspaceSlug]/(app)/runs/[runId]/page";
import { PortalRootProvider } from "@/components/ui/portal-root";
import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";
import { Constants } from "@/lib/supabase/database.types";

import { RunsList } from "./runs-list";
import { parseRunsListQuery, runListReturn } from "./runs-list-state";
import { catalogRun, NOW, WORKSPACE_ID } from "./runs-list.fixtures";

const optional = <T,>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });
const cursor = fc
  .array(fc.constantFrom(..."ABCXYZabcxyz0123456789_-"), { maxLength: 768, minLength: 1 })
  .map((characters) => characters.join(""));

/** The address parameters of a valid Runs list, filtered or not, on any page. */
const listParams = fc
  .record({
    cursor: optional(cursor),
    factory: optional(fc.oneof(fc.constant("all"), fc.uuid())),
    limit: optional(fc.integer({ max: 50, min: 1 }).map(String)),
    prompt: optional(fc.record({ agentId: fc.uuid(), agentPromptRevisionId: fc.uuid() })),
    provider: optional(fc.constantFrom(...AGENT_PROVIDERS)),
    sessionId: optional(fc.uuid()),
    stageId: optional(fc.uuid()),
    status: optional(fc.constantFrom(...Constants.public.Enums.agent_run_status)),
  })
  .map(({ prompt, ...params }) =>
    Object.fromEntries(
      Object.entries({ ...params, ...prompt }).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, value] as const],
      ),
    ),
  );
const slug = fc.stringMatching(/^[a-z][a-z0-9]{0,8}(-[a-z0-9]{1,5})?$/);

/** Opens an address the way the browser and the page's `searchParams` do. */
function visit(href: string) {
  const url = new URL(href, "https://wallie.test");
  return { params: Object.fromEntries(url.searchParams), path: url.pathname };
}

const link = (scope: HTMLElement, name: RegExp) =>
  visit(within(scope).getByRole("link", { name }).getAttribute("href")!);

/** Shows the Runs list at an address and follows the link of its one listed run. */
function openRunFromList(workspaceSlug: string, params: Record<string, string>) {
  const { factory, ...filters } = params;
  const query = parseRunsListQuery(filters).data;
  if (!query) throw new Error("The generated list address is not valid.");
  cleanup();
  render(
    <PortalRootProvider>
      <RunsList
        data={{
          query,
          state: { kind: "ready", page: { nextCursor: null, runs: [catalogRun(1)] } },
          workspaceId: WORKSPACE_ID,
          workspaceSlug,
        }}
        factoryQuery={factory}
        initialNow={NOW}
      />
    </PortalRootProvider>,
  );
  return link(screen.getByRole("table", { name: "Runs" }), /^Session —/);
}

/** Shows the run's page at an address and follows its back link. */
async function goBack(workspaceSlug: string, address: ReturnType<typeof visit>) {
  const run = catalogRun(1);
  expect(address.path).toBe(`/w/${workspaceSlug}/runs/${run.id}`);
  io.run.mockResolvedValue({
    artifact: { kind: "none" },
    canCaptureBenchmark: false,
    run,
    skills: { kind: "unrecorded" },
    transcript: null,
    workspaceId: WORKSPACE_ID,
    workspaceSlug,
  });
  cleanup();
  render(
    await RunInspectorPage({
      params: Promise.resolve({ runId: run.id, workspaceSlug }),
      searchParams: Promise.resolve(address.params),
    }),
  );
  return link(document.body, /^Back to/);
}

afterEach(cleanup);

describe("Returning from a run to the Runs list", () => {
  // Fix: 4b93c559 (#819)
  it("leads back to the same filters, factory and page from every valid Runs list address", async () => {
    await fc.assert(
      fc.asyncProperty(slug, listParams, async (workspaceSlug, params) => {
        const back = await goBack(workspaceSlug, openRunFromList(workspaceSlug, params));
        // The list opens an old link to the retired Starting filter as Running.
        const shown = params.status === "started" ? { ...params, status: "running" } : params;
        expect(back).toEqual({ params: shown, path: `/w/${workspaceSlug}/runs` });
      }),
      { numRuns: 20 },
    );
  });

  // Fix: 4b93c559 (#819)
  it("never leads outside this workspace's Runs list, whatever the return value says", () => {
    const hostile = fc.oneof(
      fc.string(),
      fc.webUrl(),
      fc.constantFrom("//evil.test", "/w/other/runs", "status=error&status=queued", "factory=x"),
      fc
        .tuple(listParams, fc.string({ minLength: 1 }), fc.string())
        .map(([params, key, value]) =>
          new URLSearchParams({ ...params, [`x${key}`]: value }).toString(),
        ),
      fc.array(fc.string(), { maxLength: 3 }),
      fc.constant(undefined),
    );
    fc.assert(
      fc.property(slug, hostile, (workspaceSlug, raw) => {
        const back = runListReturn(workspaceSlug, raw);
        if (!back) return;
        const { params, path } = visit(back.href);
        const { factory, ...filters } = params;
        expect(new URL(back.href, "https://wallie.test").origin).toBe("https://wallie.test");
        expect(path).toBe(`/w/${workspaceSlug}/runs`);
        expect(factory ?? "all").toMatch(/^(?:all|[0-9a-fA-F-]{36})$/);
        expect(parseRunsListQuery(filters).success).toBe(true);
      }),
    );
  });
});
