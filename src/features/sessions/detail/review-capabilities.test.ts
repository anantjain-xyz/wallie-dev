import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

const { loadPinnedFactoryExecution } = vi.hoisted(() => ({
  loadPinnedFactoryExecution: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock("@/lib/factory-definitions/runtime-definition", () => ({ loadPinnedFactoryExecution }));

import {
  canApproveSessionStage,
  loadSessionReviewCapabilities,
  loadSessionStageApprovers,
  resolveLatestRunFailure,
} from "@/features/sessions/detail/review-capabilities";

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

function supabaseWithTables(results: Record<string, { data: unknown; error: unknown }>) {
  return {
    from: vi.fn((table: string) => {
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn(() => query),
        order: vi.fn(() => query),
        limit: vi.fn(() => query),
        maybeSingle: vi.fn(async () => results[table] ?? { data: null, error: null }),
      };
      return query;
    }),
  };
}

describe("loadSessionReviewCapabilities viewer reads", () => {
  const input = {
    memberUserId: "user-1",
    sessionId: "session-1",
    stageId: "stage-plan",
    workspaceId: "workspace-1",
  };
  const session = {
    pipeline_id: "pipeline-1",
    workspace_id: "workspace-1",
    factory_id: "factory-1",
    execute_pinned_definition: false,
    factory_definition_revision_id: null,
  };

  it("surfaces a membership read error instead of reporting no approval access", async () => {
    const error = { code: "57014", message: "canceling statement due to statement timeout" };
    const supabase = supabaseWithTables({
      workspace_members: { data: null, error },
      sessions: { data: session, error: null },
    });

    await expect(
      loadSessionReviewCapabilities({ ...input, supabase: supabase as never }),
    ).rejects.toBe(error);
  });

  it("surfaces a session read error instead of reporting no approval access", async () => {
    const error = { code: "57014", message: "canceling statement due to statement timeout" };
    const supabase = supabaseWithTables({
      workspace_members: { data: { id: "member-1", role: "owner" }, error: null },
      sessions: { data: null, error },
    });

    await expect(
      loadSessionReviewCapabilities({ ...input, supabase: supabase as never }),
    ).rejects.toBe(error);
  });

  it("still denies approval when the viewer is not an active member", async () => {
    const supabase = supabaseWithTables({
      workspace_members: { data: null, error: null },
      sessions: { data: session, error: null },
    });

    await expect(
      loadSessionReviewCapabilities({ ...input, supabase: supabase as never }),
    ).resolves.toMatchObject({ canApprove: false, canManageRetainedContent: false });
  });
});

describe("approvers of a pinned stage", () => {
  const session = {
    execute_pinned_definition: true,
    factory_definition_revision_id: "revision-1",
    pipeline_id: "pipeline-1",
    workspace_id: "workspace-1",
  };
  type Result = { data: { id: string }[] | null; error: unknown };

  async function load(result: Result) {
    loadPinnedFactoryExecution.mockResolvedValueOnce({
      stages: [{ anyoneCanApprove: false, approverMemberIds: ["removed", "listed"], id: "plan" }],
    });
    const members = { eq: () => members, in: async () => result, select: () => members };
    return loadSessionStageApprovers({ from: () => members } as never, session, "plan");
  }

  it("falls back to owners and admins once no listed approver is active", async () => {
    const stage = await load({ data: [], error: null });
    expect(canApproveSessionStage(stage, { id: "owner", role: "owner" })).toBe(true);
    expect(canApproveSessionStage(stage, { id: "admin", role: "admin" })).toBe(true);
    expect(canApproveSessionStage(stage, { id: "other", role: "member" })).toBe(false);
  });

  it("stays exclusive while one listed approver is active", async () => {
    const stage = await load({ data: [{ id: "listed" }], error: null });
    expect(canApproveSessionStage(stage, { id: "listed", role: "member" })).toBe(true);
    expect(canApproveSessionStage(stage, { id: "owner", role: "owner" })).toBe(false);
  });

  it("surfaces a member read error instead of opening the stage to owners", async () => {
    const error = { code: "57014", message: "canceling statement due to statement timeout" };
    await expect(load({ data: null, error })).rejects.toBe(error);
  });
});
