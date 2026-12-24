import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { PIPELINE_STATUS_FILTERS } from "@/features/pipeline/types";
import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ requireWorkspaceAccessById: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => mocked);

import { GET, POST } from "./route";

type Session = { id: string; title: string; status: string };
type PageArgs = Database["public"]["Functions"]["get_filtered_pipeline_dashboard_page"]["Args"];

const uuid = (slot: number) => `77aba72d-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const [workspaceId, factoryId, pipelineId, stageId] = [uuid(1), uuid(2), uuid(3), uuid(4)];
const url = `http://localhost/api/workspaces/${workspaceId}/pipeline-dashboard`;
const context = { params: Promise.resolve({ workspaceId }) };

const matches = (session: Session, query: string, status: string) =>
  session.title.toLowerCase().includes(query.trim().toLowerCase()) &&
  (status === "all" || session.status === status);

// A database whose page function filters by what it is sent and returns one page at a time.
function database(sessions: Session[]) {
  const page = (args: PageArgs) => {
    const matching = sessions.filter((session) =>
      matches(session, args.search_query ?? "", args.status_filter ?? "all"),
    );
    const left = matching.filter(({ id }) => !args.cursor_seen_ids?.includes(id));
    const limit = args.page_limit ?? 25;
    return {
      lanes: [
        {
          id: stageId,
          pipeline: { id: pipelineId, isDefault: true, name: "Pipeline" },
          activeCount: sessions.length,
          totalCount: matching.length,
          cards: left.slice(0, limit),
          cursor: left.length > limit ? { pipelineId, stageId } : null,
        },
      ],
    };
  };
  const tables: Record<string, unknown[]> = {
    factories: [{ id: factoryId, name: "Default" }],
    pipelines: [{ factory_id: factoryId }],
    sessions: sessions.slice(0, 1).map(({ id }) => ({ id })),
  };
  return createClient<Database>("https://board.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.replace("/rest/v1/", "");
        return Response.json(
          name === "rpc/get_filtered_pipeline_dashboard_page"
            ? page(JSON.parse(String(init?.body)) as PageArgs)
            : (tables[name] ?? []),
        );
      },
    },
  });
}

const board = fc
  .array(
    fc.record({
      verb: fc.constantFrom("Fix", "Add"),
      status: fc.constantFrom(...PIPELINE_STATUS_FILTERS.filter((status) => status !== "all")),
    }),
    { minLength: 60, maxLength: 120 },
  )
  .map((cases) =>
    cases.map(({ verb, status }, index) => ({
      id: uuid(100 + index),
      title: `${verb} the export ${index}`,
      status,
    })),
  );
const filter = fc
  .record({
    query: fc.constantFrom("", "fix", " ADD ", "export 7", "fix the"),
    status: fc.constantFrom(...PIPELINE_STATUS_FILTERS),
  })
  .filter(({ query, status }) => query !== "" || status !== "all");

describe("Pipeline dashboard route", () => {
  // Fix: 77aba72d (#827)
  it("lists every session that matches the search and status across a lane's pages, and no other", async () => {
    await fc.assert(
      fc.asyncProperty(board, filter, async (sessions, { query, status }) => {
        mocked.requireWorkspaceAccessById.mockResolvedValue({
          ok: true,
          context: { supabase: database(sessions) },
        });
        const search = `?${new URLSearchParams({ q: query, status })}`;
        const first = await GET(new Request(url + search), context);
        expect(first.status).toBe(200);
        let lane = (await first.json()).lanes[0];
        const seenIds: string[] = lane.cards.map(({ id }: Session) => id);
        while (lane.cursor) {
          const body = JSON.stringify({ cursor: lane.cursor, pipelineId, stageId, seenIds });
          const next = await POST(new Request(url + search, { method: "POST", body }), context);
          expect(next.status).toBe(200);
          lane = (await next.json()).lane;
          seenIds.push(...lane.cards.map(({ id }: Session) => id));
          expect(lane.cards.length).toBeGreaterThan(0);
        }
        const wanted = sessions.filter((session) => matches(session, query, status));
        expect(seenIds).toEqual(wanted.map(({ id }) => id));
        expect(lane.totalCount).toBe(wanted.length);
      }),
      { numRuns: 40 },
    );
  });
});
