import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
}));

vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.getSupabaseUserOrNull }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

const sessionId = "99999999-9999-4999-8999-999999999999";
const context = { params: Promise.resolve({ sessionId }) };
const row = {
  id: "88888888-8888-4888-8888-888888888888",
  reason: "ci_failure",
  outcome: "started",
  skip_reason: null,
  head_sha: "f".repeat(40),
  pr_number: 12,
  artifact_version: 2,
  repair_number: 1,
  repair_attempts_used: null,
  repair_attempts_limit: null,
  failed_checks: [{ kind: "check_run", name: "lint", conclusion: "failure", extra: "dropped" }],
  run_id: null,
  created_at: "2026-12-08T00:00:00+00:00",
  finished_at: null,
};

function client(session: unknown, rows: unknown[], error: unknown = null, threads: unknown[] = []) {
  const selected: string[] = [];
  return {
    selected,
    from: (table: string) => {
      const builder = {
        select: (columns: string) => {
          selected.push(`${table}:${columns}`);
          return builder;
        },
        eq: () => builder,
        in: () => builder,
        order: () => builder,
        limit: async () => ({
          data: table === "session_review_thread_dispositions" ? threads : rows,
          error,
        }),
        maybeSingle: async () => ({ data: session, error: null }),
      };
      return builder;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
});

describe("GET /api/sessions/[sessionId]/review-repairs", () => {
  it("returns presentable repairs without evidence text", async () => {
    const server = client({ id: sessionId }, [row, { ...row, id: "bad", outcome: "unknown" }]);
    mocked.createSupabaseServerClient.mockResolvedValue(server);
    const response = await GET(new Request("http://localhost"), context);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.repairs).toHaveLength(1);
    expect(body.repairs[0]).toMatchObject({
      outcome: "started",
      repairLimit: 3,
      failedChecks: [{ kind: "check_run", name: "lint", conclusion: "failure" }],
    });
    expect(server.selected.join()).not.toMatch(/evidence|rendered_feedback_text/);
  });

  it("returns per-thread results without the write-back lease or comment text", async () => {
    const repairRow = {
      ...row,
      reason: "review_comments",
      failed_checks: [],
      review_threads: [{ key: "t1", threadId: "PRRT_1", rootCommentId: 1, lastCommentId: 2 }],
    };
    const server = client({ id: sessionId }, [repairRow], null, [
      {
        repair_id: row.id,
        thread_key: "t1",
        path: "src/a.ts",
        line: 4,
        disposition: "declined",
        reason: "Not applicable here.",
        write_back_status: "done",
        write_back_error: null,
      },
      { repair_id: row.id, thread_key: "t2", disposition: "bogus" },
    ]);
    mocked.createSupabaseServerClient.mockResolvedValue(server);
    const response = await GET(new Request("http://localhost"), context);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.repairs[0]).toMatchObject({
      reason: "review_comments",
      reviewThreads: [
        {
          path: "src/a.ts",
          line: 4,
          disposition: "declined",
          reason: "Not applicable here.",
          writeBack: "done",
          writeBackError: null,
        },
      ],
    });
    expect(server.selected.join()).not.toMatch(/claim_token|evidence|rendered_feedback_text/);
  });

  it("requires a user and a readable session", async () => {
    mocked.getSupabaseUserOrNull.mockResolvedValueOnce(null);
    mocked.createSupabaseServerClient.mockResolvedValue(client(null, []));
    expect((await GET(new Request("http://localhost"), context)).status).toBe(401);
    expect((await GET(new Request("http://localhost"), context)).status).toBe(404);
    expect(
      (
        await GET(new Request("http://localhost"), {
          params: Promise.resolve({ sessionId: "nope" }),
        })
      ).status,
    ).toBe(404);
  });

  it("does not leak load errors", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue(
      client({ id: sessionId }, [], { message: "secret" }),
    );
    const response = await GET(new Request("http://localhost"), context);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret");
  });
});
