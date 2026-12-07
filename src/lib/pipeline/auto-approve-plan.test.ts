import { beforeEach, describe, expect, it, vi } from "vitest";

const { handleApproval } = vi.hoisted(() => ({ handleApproval: vi.fn() }));

vi.mock("./approval", () => ({ handleApproval }));

import { drainAutoApprovedPlanStages, maybeAutoApprovePlanStage } from "./auto-approve-plan";

const session = {
  artifact_review_revision: 4,
  archived_at: null,
  auto_approve_plan_attempted_artifact_id: null,
  auto_approve_plan_stage_id: "stage-plan",
  created_at: "2026-12-01T00:00:00.000Z",
  creator_member_id: "member-1",
  current_artifact_id: "artifact-1",
  current_artifact_version: 2,
  current_stage_id: "stage-plan",
  execution_purpose: "production",
  id: "session-1",
  phase_status: "awaiting_review",
  updated_at: "2026-12-01T00:00:00.000Z",
  workspace_id: "workspace-1",
};

function sessionAdmin(row: typeof session | null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  const select = vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle })) }));
  const markAttempted = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn(() => ({ eq: vi.fn(() => ({ eq: markAttempted })) }));
  return { admin: { from: vi.fn(() => ({ select, update })) }, markAttempted };
}

describe("maybeAutoApprovePlanStage", () => {
  beforeEach(() => handleApproval.mockReset());

  it("approves the pinned plan artifact as the creator", async () => {
    handleApproval.mockResolvedValue({ jobId: "job-build", success: true });
    const { admin } = sessionAdmin(session);

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      jobId: "job-build",
      status: "approved",
    });
    expect(handleApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        approverMemberId: "member-1",
        expectedArtifactId: "artifact-1",
        expectedReviewRevision: 4,
        expectedStageId: "stage-plan",
        expectedWorkspaceId: "workspace-1",
        sessionId: "session-1",
        version: 2,
      }),
    );
  });

  it("records a permanent refusal so maintenance does not spin", async () => {
    handleApproval.mockResolvedValue({ error: "blocked", errorCode: "PT428", success: false });
    const { admin, markAttempted } = sessionAdmin(session);

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      code: "PT428",
      status: "refused",
    });
    expect(markAttempted).toHaveBeenCalledOnce();
  });

  it("leaves a transient failure eligible for retry", async () => {
    handleApproval.mockResolvedValue({
      error: "prep",
      errorCode: "approval_preparation_failed",
      success: false,
    });
    const { admin, markAttempted } = sessionAdmin(session);

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      code: "approval_preparation_failed",
      status: "retry",
    });
    expect(markAttempted).not.toHaveBeenCalled();
  });

  it("skips sessions that are not awaiting plan review", async () => {
    const { admin } = sessionAdmin({ ...session, phase_status: "in_progress" });

    await expect(maybeAutoApprovePlanStage(admin as never, session.id)).resolves.toEqual({
      status: "skipped",
    });
    expect(handleApproval).not.toHaveBeenCalled();
  });
});

describe("drainAutoApprovedPlanStages", () => {
  beforeEach(() => handleApproval.mockReset());

  it("sweeps eligible pending sessions", async () => {
    handleApproval.mockResolvedValue({ success: true });
    const maybeSingle = vi.fn().mockResolvedValue({ data: session, error: null });
    const limit = vi.fn().mockResolvedValue({ data: [{ id: "session-1" }], error: null });
    const sessionEq = vi.fn(() => ({ maybeSingle }));
    const query = {
      eq: vi.fn(() => query),
      is: vi.fn(() => query),
      limit,
      maybeSingle,
      not: vi.fn(() => query),
      order: vi.fn(() => query),
    };
    sessionEq.mockImplementation(() => query);
    const select = vi.fn(() => query);
    const from = vi.fn(() => ({ select }));

    await expect(drainAutoApprovedPlanStages({ from } as never)).resolves.toEqual({
      approved: 1,
      refused: 0,
      retry: 0,
      skipped: 0,
    });
  });
});
