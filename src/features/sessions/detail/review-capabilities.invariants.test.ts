import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { canManageSessionRetainedContent } from "@/features/sessions/detail/retained-content-access";
import {
  loadSessionReviewCapabilities,
  resolveLatestRunFailure,
} from "@/features/sessions/detail/review-capabilities";

type Row = Record<string, unknown>;
type Failure = { code: string; message: string };
type Client = Parameters<typeof loadSessionReviewCapabilities>[0]["supabase"];

/** A database in which each table answers with its row, no row, or a read error. */
function client(rows: Record<string, Row | null>, failures: Partial<Record<string, Failure>>) {
  return {
    from(table: string) {
      if (!(table in rows)) throw new Error(`Unexpected table ${table}`);
      const error = failures[table] ?? null;
      const query: Record<string, unknown> = {
        maybeSingle: async () => ({ data: error ? null : rows[table], error }),
      };
      for (const step of ["eq", "is", "limit", "order", "select"]) query[step] = () => query;
      return query;
    },
  } as unknown as Client;
}

const failure = fc.record({
  code: fc.constantFrom("57014", "PGRST301", "08006", ""),
  message: fc.string(),
});
const role = fc.constantFrom("owner", "admin", "member");
const world = fc
  .record({
    anyoneCanApprove: fc.boolean(),
    factoryRole: fc.constantFrom("manager", "member", null),
    found: fc.record({ member: fc.boolean(), session: fc.boolean() }),
    listed: fc.constantFrom("nobody", "viewer", "someone else"),
    role,
    runStatus: fc.constantFrom("error", "success", "running", null),
  })
  .map((state) => ({
    ...state,
    rows: {
      agent_runs: state.runStatus && {
        created_at: "2026-12-01T00:00:00.000Z",
        id: "run",
        stage_id: "stage",
        stage_slug: "build",
        status: state.runStatus,
        updated_at: "2026-12-01T00:00:00.000Z",
      },
      factory_members: state.factoryRole && { role: state.factoryRole },
      pipeline_stages: {
        anyone_can_approve: state.anyoneCanApprove,
        approver_member_ids: { nobody: [], "someone else": ["other"], viewer: ["viewer"] }[
          state.listed
        ],
      },
      sessions: state.found.session
        ? {
            execute_pinned_definition: false,
            factory_definition_revision_id: null,
            factory_id: "factory",
            pipeline_id: "pipeline",
            workspace_id: "workspace",
          }
        : null,
      workspace_members: state.found.member ? { id: "viewer", role: state.role } : null,
    } satisfies Record<string, Row | null>,
  }));

const load = (supabase: Client) =>
  loadSessionReviewCapabilities({
    memberUserId: "user",
    sessionId: "session",
    stageId: "stage",
    supabase,
    workspaceId: "workspace",
  });

describe("review capabilities", () => {
  // Fix: 2f9e0d55 (#1172)
  it("never answers when the viewer's membership or the session could not be read, and otherwise grants approval exactly to the stage's approvers", async () => {
    await fc.assert(
      fc.asyncProperty(
        world,
        failure,
        fc.constantFrom("workspace_members", "sessions"),
        async (state, error, table) => {
          await expect(load(client(state.rows, { [table]: error }))).rejects.toBe(error);

          const administers = state.role !== "member";
          const mayApprove =
            state.anyoneCanApprove ||
            (state.listed === "nobody" ? administers : state.listed === "viewer");
          const known = state.found.member && state.found.session;
          expect((await load(client(state.rows, {}))).canApprove).toBe(known && mayApprove);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 41a704a8 (#1163)
  it("never answers whether the latest run failed when the run could not be read, and otherwise reports exactly its failure", async () => {
    await fc.assert(
      fc.asyncProperty(world, failure, async (state, error) => {
        const unreadable = client(state.rows, { agent_runs: error });
        await expect(
          resolveLatestRunFailure({ sessionId: "session", supabase: unreadable }),
        ).rejects.toBe(error);

        const answer = await resolveLatestRunFailure({
          sessionId: "session",
          supabase: client(state.rows, {}),
        });
        const failed = state.runStatus === "error";
        expect(answer).toMatchObject({
          failedStageSlug: failed ? "build" : null,
          hasFailedRun: failed,
        });
        expect(answer.latestRun?.status ?? null).toBe(state.runStatus);
      }),
      { numRuns: 100 },
    );
  });
});

describe("retained content access", () => {
  // Fix: 2f9e0d55 (#1172)
  it("never answers for a member whose factory role could not be read, and otherwise admits workspace administrators and factory managers only", async () => {
    await fc.assert(
      fc.asyncProperty(world, failure, async (state, error) => {
        const decide = (
          memberRole: typeof state.role,
          failures: Partial<Record<string, Failure>>,
        ) =>
          canManageSessionRetainedContent(
            client(state.rows, failures),
            { factoryId: "factory", workspaceId: "workspace" },
            { id: "viewer", role: memberRole },
          );
        await expect(decide("member", { factory_members: error })).rejects.toBe(error);
        expect(await decide(state.role, {})).toBe(
          state.role !== "member" || state.factoryRole === "manager",
        );
      }),
      { numRuns: 100 },
    );
  });
});
