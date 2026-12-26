// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ layout: vi.fn(), page: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ push() {}, refresh() {} }),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: io.layout,
}));
vi.mock("@/features/wallie/run-catalog", () => ({
  loadWorkspaceRunCatalogPage: io.page,
  RunCatalogCursorError: class extends Error {},
  RunCatalogWorkspaceUnavailableError: class extends Error {},
}));

import { PortalRootProvider } from "@/components/ui/portal-root";

import type { WorkspaceRunCatalogPage } from "./run-catalog";
import { RunsList } from "./runs-list";
import { loadRunsListData } from "./runs-list-data";
import { catalogRun, NOW, uuid, WORKSPACE_ID } from "./runs-list.fixtures";

const FACTORY = { id: "f0000000-0000-4000-8000-000000000001", name: "Release" };

type Row = Record<string, unknown> & { id: string };

/** The two tables behind the filter options, read with the filters, order and range asked for. */
function database(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const read = async () => ({ data: rows, error: null });
    const query = {
      eq: (column: string, value: unknown) => {
        if (column === "id") rows = rows.filter((row) => row.id === value);
        return query;
      },
      limit: (count: number) => {
        rows = rows.slice(0, count);
        return query;
      },
      order: (column: string, { ascending = true } = {}) => {
        const direction = ascending ? 1 : -1;
        rows.sort((a, b) => (String(a[column]) < String(b[column]) ? -direction : direction));
        return query;
      },
      range: (first: number, last: number) => {
        rows = rows.slice(first, last + 1);
        return query;
      },
      select: () => query,
      then: (resolve: (value: unknown) => unknown) => read().then(resolve),
    };
    return query;
  };
  return { from };
}

afterEach(cleanup);

describe("Runs list page", () => {
  // Fix: 4b93c559 (#819)
  it("names the applied session and stage whichever runs are on the current page", async () => {
    const scenario = fc.record({
      factoryId: fc.constantFrom(undefined, FACTORY.id),
      // The runs on this page: which session and stage each belongs to.
      page: fc.array(fc.record({ session: fc.nat(30), stage: fc.nat(600) }), { maxLength: 5 }),
      session: fc.option(fc.nat(30)),
      sessions: fc.integer({ max: 30, min: 1 }),
      stage: fc.option(fc.nat(600)),
      // Stage choices are read 250 at a time.
      stages: fc.oneof(fc.integer({ max: 5, min: 1 }), fc.constantFrom(249, 250, 251, 600)),
      title: fc.stringMatching(/^[A-Z][a-z]{2,8}( [a-z]{2,8}){0,3}$/),
    });
    await fc.assert(
      fc.asyncProperty(scenario, async (input) => {
        cleanup();
        const sessions = Array.from({ length: input.sessions }, (_, index) => ({
          factories: { name: FACTORY.name },
          id: uuid("b", index),
          number: index + 1,
          title: `${input.title} ${index}`,
        }));
        const stages = Array.from({ length: input.stages }, (_, index) => ({
          archived_at: null,
          id: uuid("c", index),
          name: `Stage ${index}`,
          pipelines: { factories: { name: FACTORY.name }, name: "Default" },
        }));
        const session = input.session === null ? null : sessions[input.session % sessions.length]!;
        const stage = input.stage === null ? null : stages[input.stage % stages.length]!;
        const runs = input.page.map((row, index) => {
          const rowSession = sessions[row.session % sessions.length]!;
          const rowStage = stages[row.stage % stages.length]!;
          return catalogRun(index, {
            sessionId: rowSession.id,
            sessionNumber: rowSession.number,
            sessionTitle: rowSession.title,
            stageId: rowStage.id,
            stageName: rowStage.name,
          });
        });
        io.layout.mockResolvedValue({
          supabase: database({ pipeline_stages: stages, sessions }),
          workspace: { id: WORKSPACE_ID, slug: "acme" },
        });
        // Reads with a status are for the runs in flight, which this page has none of.
        io.page.mockImplementation(
          async ({ query }: { query: { status?: string } }): Promise<WorkspaceRunCatalogPage> =>
            query.status ? { nextCursor: null, runs: [] } : { nextCursor: "more", runs },
        );

        const data = await loadRunsListData(
          "acme",
          { sessionId: session?.id, stageId: stage?.id },
          [FACTORY],
          input.factoryId,
        );
        render(
          <PortalRootProvider>
            <RunsList data={data} initialNow={NOW} />
          </PortalRootProvider>,
        );

        const bar = within(screen.getByRole("group", { name: "Run filters" }));
        const chips = screen
          .queryAllByRole("button", { name: /^Remove filter: (Session|Stage)/ })
          .map((chip) => chip.textContent);
        const picker = bar.getByRole("combobox", { name: "Session" });
        const stageControl = bar.getByRole("combobox", { name: /^Stage/ });
        const sessionName = session && `#${session.number} ${session.title}`;
        expect((picker as HTMLInputElement).value).toBe(sessionName ?? "Any session");
        expect(stageControl.textContent).toContain(stage ? `${stage.name} · Default` : "Any");
        expect(chips).toHaveLength(Number(Boolean(session)) + Number(Boolean(stage)));
        for (const name of [sessionName, stage && `${stage.name} · Default`])
          if (name) expect(chips.some((chip) => chip?.includes(name))).toBe(true);
      }),
      { numRuns: 25 },
    );
  });
});
