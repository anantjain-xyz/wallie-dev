import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";
import type { SupabaseClient } from "@supabase/supabase-js";

import { loadPreviousStageFailure, MAX_PREVIOUS_FAILURE_CHARS } from "./retry-failure";

const job = {
  id: "job-2",
  workspace_id: "ws-1",
  session_id: "sess-1",
  stage_id: "stage-build",
  created_at: "2026-12-10T01:51:12.044Z",
};

function adminReturning(result: { data: unknown; error: unknown }) {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "neq", "lt", "order"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  builder.limit = (...args: unknown[]) => {
    calls.push(["limit", ...args]);
    return Promise.resolve(result);
  };
  const from = vi.fn(() => builder);
  return { admin: { from } as unknown as SupabaseClient<Database>, calls, from };
}

describe("loadPreviousStageFailure", () => {
  it("returns the error of the stage's immediately preceding failed job", async () => {
    const error =
      "Wallie could not complete validation on the exact checkpoint. Diagnostic: stage=plan failure=invalid_schema path=commands.1.command issue=too_big.";
    const { admin, calls, from } = adminReturning({
      data: [{ status: "error", last_error: `${error}\n` }],
      error: null,
    });

    await expect(loadPreviousStageFailure(admin, job)).resolves.toBe(error);
    expect(from).toHaveBeenCalledWith("agent_jobs");
    expect(calls).toEqual(
      expect.arrayContaining([
        ["eq", "workspace_id", "ws-1"],
        ["eq", "session_id", "sess-1"],
        ["eq", "stage_id", "stage-build"],
        ["neq", "id", "job-2"],
        ["lt", "created_at", job.created_at],
        ["order", "created_at", { ascending: false }],
        ["limit", 1],
      ]),
    );
  });

  it.each([
    ["a successful predecessor", [{ status: "success", last_error: "stale" }]],
    ["a failed predecessor without an error", [{ status: "error", last_error: "  " }]],
    ["no predecessor", []],
  ])("returns null for %s", async (_, data) => {
    const { admin } = adminReturning({ data, error: null });
    await expect(loadPreviousStageFailure(admin, job)).resolves.toBeNull();
  });

  it("returns null without querying when the job has no stage", async () => {
    const { admin, from } = adminReturning({ data: [], error: null });
    await expect(loadPreviousStageFailure(admin, { ...job, stage_id: null })).resolves.toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("never blocks the attempt on a read error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { admin } = adminReturning({ data: null, error: { code: "42501" } });
    await expect(loadPreviousStageFailure(admin, job)).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("bounds a long recorded error", async () => {
    const { admin } = adminReturning({
      data: [{ status: "error", last_error: "e".repeat(MAX_PREVIOUS_FAILURE_CHARS + 50) }],
      error: null,
    });
    const failure = await loadPreviousStageFailure(admin, job);
    expect(failure).toHaveLength(MAX_PREVIOUS_FAILURE_CHARS + 1);
    expect(failure?.endsWith("…")).toBe(true);
  });
});
