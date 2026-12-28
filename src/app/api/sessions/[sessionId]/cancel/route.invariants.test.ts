import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: async () => ({ response: null, result: {} }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { POST } from "./route";

type Row = Record<string, unknown>;

const SESSION: Row = {
  archived_at: null,
  current_artifact_id: null,
  current_artifact_version: 0,
  current_stage_id: "stage-1",
  currentStage: { description: "", id: "stage-1", name: "Plan", position: 1, slug: "plan" },
  execute_pinned_definition: false,
  factory_id: "factory-1",
  id: "51000000-0000-4000-8000-000000000001",
  phase_status: "in_progress",
  rejection_count: 0,
  updated_at: "2026-12-01T00:00:00.000Z",
  workspace_id: "ws-1",
};

/** Table reads: one row for the session and the member, no sandboxes to clean up. */
function from(table: string) {
  const row = table === "sessions" ? SESSION : table === "workspace_members" ? { id: "m-1" } : null;
  const query = {
    eq: () => query,
    in: () => query,
    maybeSingle: async () => ({ data: row, error: null }),
    select: () => query,
    then: <T>(resolve: (result: unknown) => T) =>
      Promise.resolve({ data: [], error: null }).then(resolve),
  };
  return query;
}

/** Posts one stop request while `running` is the session's active run; returns what was canceled. */
async function stop(text: string, running: string) {
  const canceled: string[] = [];
  // Both cancellation functions keep their database contract: without an expected run the
  // session's active run is canceled, with one only that run can be.
  const cancel = (name: string, args: Row) => {
    const expected = args.expected_run_id ?? args.p_expected_run_id;
    const matches = expected === undefined || expected === running;
    if (matches) canceled.push(running);
    const receipt = { job_ids: matches ? ["job"] : [], replayed: false, run_ids: [...canceled] };
    if (name !== "cancel_session_command_once") return { data: [receipt], error: null };
    return matches
      ? { data: receipt, error: null }
      : { data: null, error: { code: "P0003", message: "Session generation changed." } };
  };
  mocked.createSupabaseServerClient.mockResolvedValue({ from });
  mocked.createSupabaseAdminClient.mockReturnValue({
    from,
    rpc: (name: string, args: Row) => {
      const answer = Promise.resolve(cancel(name, args));
      return Object.assign(answer, { single: () => answer });
    },
  });
  const response = await POST(
    new Request("http://localhost/api/sessions/session-1/cancel", { body: text, method: "POST" }),
    { params: Promise.resolve({ sessionId: "51000000-0000-4000-8000-000000000001" }) },
  );
  return { canceled, status: response.status };
}

describe("POST /api/sessions/[sessionId]/cancel", () => {
  // Fix: e2aef8d8 (#680)
  it("stops only the run the request names, and answers 409 without stopping any when another run is active", async () => {
    const run = fc.uuid();
    await fc.assert(
      fc.asyncProperty(run, fc.option(run), run, async (seen, newer, requestId) => {
        const running = newer ?? seen;
        const answer = await stop(JSON.stringify({ expectedRunId: seen, requestId }), running);
        expect({ running, seen, ...answer }).toEqual({
          canceled: running === seen ? [seen] : [],
          running,
          seen,
          status: running === seen ? 200 : 409,
        });
      }),
      {
        examples: [
          [
            "11111111-1111-4111-8111-111111111111",
            "22222222-2222-4222-8222-222222222222",
            "33333333-3333-4333-8333-333333333333",
          ],
        ],
        numRuns: 100,
      },
    );
  });

  // Fix: e2aef8d8 (#680)
  it("answers 400 and stops nothing for every body that does not name one run and one request id", async () => {
    const running = "11111111-1111-4111-8111-111111111111";
    const valid = { expectedRunId: running, requestId: "33333333-3333-4333-8333-333333333333" };
    const wrong = fc.oneof(fc.jsonValue(), fc.constantFrom("", "run-1", null, 7, undefined));
    const key = fc.constantFrom("expectedRunId", "requestId", "reason");
    const text = fc.oneof(
      fc.constantFrom("", "{", "{}", "null"),
      fc.jsonValue().map((value) => JSON.stringify(value)),
      fc
        .tuple(key, wrong)
        .filter(([name, value]) => name !== "reason" || value !== undefined)
        .map(([name, value]) => JSON.stringify({ ...valid, [name]: value })),
    );
    await fc.assert(
      fc.asyncProperty(text, async (sent) => {
        expect({ sent, ...(await stop(sent, running)) }).toEqual({
          canceled: [],
          sent,
          status: 400,
        });
      }),
      { examples: [[""], [JSON.stringify({ expectedRunId: running })]], numRuns: 100 },
    );
  });
});
