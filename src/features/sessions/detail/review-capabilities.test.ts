import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { resolveLatestRunFailure } from "@/features/sessions/detail/review-capabilities";

function supabaseWithLatestRun(result: { data: unknown; error: unknown }) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    order: vi.fn(() => query),
    limit: vi.fn(() => query),
    maybeSingle: vi.fn(async () => result),
  };
  return { from: vi.fn(() => query), query };
}

describe("resolveLatestRunFailure", () => {
  it("reports the latest run's failure", async () => {
    const supabase = supabaseWithLatestRun({
      data: {
        id: "run-2",
        stage_id: "stage-build",
        stage_slug: "build",
        status: "error",
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:05:00.000Z",
      },
      error: null,
    });

    await expect(
      resolveLatestRunFailure({ sessionId: "session-1", supabase: supabase as never }),
    ).resolves.toEqual({
      failedStageSlug: "build",
      hasFailedRun: true,
      latestRun: {
        id: "run-2",
        stageId: "stage-build",
        status: "error",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:05:00.000Z",
      },
    });
    expect(supabase.from).toHaveBeenCalledWith("agent_runs");
    expect(supabase.query.eq).toHaveBeenCalledWith("session_id", "session-1");
  });

  it("reports no failure when the session has no runs", async () => {
    const supabase = supabaseWithLatestRun({ data: null, error: null });

    await expect(
      resolveLatestRunFailure({ sessionId: "session-1", supabase: supabase as never }),
    ).resolves.toEqual({ failedStageSlug: null, hasFailedRun: false, latestRun: null });
  });

  it("surfaces a read error instead of reporting no failed run", async () => {
    const error = { code: "57014", message: "canceling statement due to statement timeout" };
    const supabase = supabaseWithLatestRun({ data: null, error });

    await expect(
      resolveLatestRunFailure({ sessionId: "session-1", supabase: supabase as never }),
    ).rejects.toBe(error);
  });
});
