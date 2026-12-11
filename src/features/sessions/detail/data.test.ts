import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  verifySupabaseAuthIdentity: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/navigation", () => ({
  notFound: mocked.notFound,
  redirect: mocked.redirect,
}));

vi.mock("@/lib/supabase/auth", () => ({
  verifySupabaseAuthIdentity: mocked.verifySupabaseAuthIdentity,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import {
  loadSessionDetailPageData,
  SESSION_REVIEW_PAYLOAD_TARGET_BYTES,
  serializeSessionReviewData,
  type SessionReviewData,
} from "@/features/sessions/detail/data";
import type { WallieSessionRepository } from "@/features/wallie/types";
import { approximatePayloadSizeBytes } from "@/lib/server-timing";

const SEEDED_SESSION_18_BASELINE_RPC_BYTES = 10_603;

function verifiedIdentity(identity: { id: string } | null) {
  return {
    authUserRequests: 0,
    claimsVerifications: identity ? 1 : 0,
    durationMs: 0,
    identity,
    method: identity ? "claims-jwks" : "unknown",
  };
}

function makeRpcPayload() {
  return {
    activity: {
      repository: null as WallieSessionRepository | null,
      sessionGithubRepositoryId: "repo-private-to-server",
      sessionId: "session-18",
      workspaceId: "workspace-private-to-server",
    },
    creatorDisplayName: "Anant Jain",
    currentMember: { preferences: "must-not-cross" },
    members: [{ fullName: "must-not-cross" }],
    session: {
      archivedAt: null,
      artifacts: [
        {
          createdAt: "2026-07-11T05:32:06.176Z",
          id: "artifact-land-1",
          payload: "# Land\n\nMerged and deployed; storage bucket policies configured.",
          stageSlug: "land",
          version: 1,
        },
      ],
      createdAt: "2026-07-06T05:32:06.176Z",
      currentArtifactId: "artifact-land-1",
      currentArtifactVersion: 1,
      currentStageId: "stage-land",
      currentStageName: "must-not-cross",
      currentStagePosition: 4,
      currentStageSlug: "land",
      id: "session-18",
      linearIssueId: null,
      linearIssueUrl: null,
      number: 18,
      phaseCompletions: [
        {
          completedAt: "2026-07-06T17:32:06.176Z",
          id: "completion-plan",
          stageId: "stage-plan",
          stageSlug: "plan",
        },
      ],
      phaseStatus: "awaiting_review" as const,
      pipeline: {
        id: "pipeline-private-to-server",
        isDefault: true,
        name: "Default",
        operatingRulesMd: "must-not-cross",
        stages: [
          {
            approverMemberIds: ["must-not-cross"],
            description: "Merge the approved change once CI is green.",
            id: "stage-land",
            name: "Land",
            pipelineId: "pipeline-private-to-server",
            position: 4,
            promptTemplateMd: "must-not-cross",
            slug: "land",
          },
        ],
      },
      pipelineId: "pipeline-private-to-server",
      promptMd: "Add workspace branding.",
      pullRequestCount: 0,
      pullRequests: [],
      rejectionCount: 1,
      title: "Custom workspace branding and logo upload",
      updatedAt: "2026-07-12T05:32:06.176Z",
      workspaceId: "workspace-private-to-server",
    },
    sessionGithubRepositoryId: "repo-private-to-server",
    workspaceSlug: "acme-corp",
  };
}

describe("session review RSC contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("constructs only the documented client fields without database spreads", () => {
    const review: SessionReviewData = serializeSessionReviewData(makeRpcPayload());

    expect(Object.keys(review)).toEqual(["creatorDisplayName", "session", "workspaceSlug"]);
    expect(Object.keys(review.session)).toEqual([
      "archivedAt",
      "artifacts",
      "attachments",
      "createdAt",
      "currentArtifactId",
      "currentArtifactVersion",
      "currentStageId",
      "currentStageSlug",
      "id",
      "linearIssueId",
      "linearIssueUrl",
      "number",
      "phaseCompletions",
      "phaseStatus",
      "pipeline",
      "promptMd",
      "pullRequests",
      "title",
      "updatedAt",
    ]);
    expect(Object.keys(review.session.pipeline)).toEqual(["stages"]);
    expect(Object.keys(review.session.pipeline.stages[0]!)).toEqual([
      "description",
      "id",
      "name",
      "position",
      "slug",
    ]);
    expect(review.session.phaseCompletions).toEqual([
      {
        completedAt: "2026-07-06T17:32:06.176Z",
        id: "completion-plan",
        stageId: "stage-plan",
        stageSlug: "plan",
      },
    ]);
    expect(review.session.artifacts[0]?.id).toBe("artifact-land-1");
    expect(JSON.stringify(review)).not.toContain("must-not-cross");
    expect(JSON.stringify(review)).not.toContain("private-to-server");
  });

  it("stays below the documented target and 25% under the seeded baseline", () => {
    const reviewBytes = approximatePayloadSizeBytes(serializeSessionReviewData(makeRpcPayload()));

    expect(reviewBytes).not.toBeNull();
    expect(reviewBytes!).toBeLessThanOrEqual(SESSION_REVIEW_PAYLOAD_TARGET_BYTES);
    expect(reviewBytes!).toBeLessThanOrEqual(SEEDED_SESSION_18_BASELINE_RPC_BYTES * 0.75);
  });

  it("serializes only the private attachment metadata needed by the Run input", () => {
    const review = serializeSessionReviewData(makeRpcPayload(), [
      {
        attachment_position: 1,
        content_type: "image/png",
        id: "attachment-1",
        original_filename: "design.png",
        size_bytes: 2048,
      },
    ]);

    expect(review.session.attachments).toEqual([
      {
        contentType: "image/png",
        fileName: "design.png",
        id: "attachment-1",
        position: 1,
        sizeBytes: 2048,
      },
    ]);
    expect(JSON.stringify(review)).not.toContain("storage_path");
  });
});

describe("session detail loader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects signed-out deep links while starting auth and the detail RPC together", async () => {
    let resolveUser!: (verification: ReturnType<typeof verifiedIdentity>) => void;
    const userPromise = new Promise<ReturnType<typeof verifiedIdentity>>((resolve) => {
      resolveUser = resolve;
    });
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const from = vi.fn();

    mocked.createSupabaseServerClient.mockResolvedValue({ from, rpc });
    mocked.verifySupabaseAuthIdentity.mockReturnValue(userPromise);

    const loadPromise = loadSessionDetailPageData("acme-corp", "18");

    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    resolveUser(verifiedIdentity(null));

    await expect(loadPromise).rejects.toThrow(
      "redirect:/login?next=%2Fw%2Facme-corp%2Fsessions%2F18",
    );
    expect(mocked.redirect).toHaveBeenCalledWith("/login?next=%2Fw%2Facme-corp%2Fsessions%2F18");
  });

  it("redirects authenticated users with no workspace memberships from the detail RPC", async () => {
    const from = vi.fn();
    const rpc = vi.fn().mockResolvedValue({
      data: { access: { hasAnyWorkspace: false } },
      error: null,
    });

    mocked.createSupabaseServerClient.mockResolvedValue({ from, rpc });
    mocked.verifySupabaseAuthIdentity.mockResolvedValue(
      verifiedIdentity({ id: "user-without-workspaces" }),
    );

    await expect(loadSessionDetailPageData("acme-corp", "18")).rejects.toThrow(
      "redirect:/onboarding/workspace",
    );

    expect(mocked.redirect).toHaveBeenCalledWith("/onboarding/workspace");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(from).not.toHaveBeenCalled();
  });

  it("returns not found when the user has another workspace but cannot access the target", async () => {
    const from = vi.fn();
    const rpc = vi.fn().mockResolvedValue({
      data: { access: { hasAnyWorkspace: true } },
      error: null,
    });

    mocked.createSupabaseServerClient.mockResolvedValue({ from, rpc });
    mocked.verifySupabaseAuthIdentity.mockResolvedValue(
      verifiedIdentity({ id: "user-with-another-workspace" }),
    );

    await expect(loadSessionDetailPageData("private-workspace", "18")).rejects.toThrow("not-found");

    expect(mocked.notFound).toHaveBeenCalledOnce();
    expect(mocked.redirect).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(from).not.toHaveBeenCalled();
  });

  it("resolves canReview and a slim repository for the workbench", async () => {
    const payload = makeRpcPayload();
    payload.activity.repository = {
      defaultBranch: "main",
      defaultProgrammingLanguage: null,
      fullName: "acme/app",
      htmlUrl: "https://github.com/acme/app",
      id: "repo-1",
      isArchived: false,
      isPrivate: true,
    };

    const memberQuery = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { id: "member-1", role: "member" },
        error: null,
      }),
      select: vi.fn().mockReturnThis(),
    };
    const stageQuery = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { anyone_can_approve: true, approver_member_ids: [] },
        error: null,
      }),
      select: vi.fn().mockReturnThis(),
    };
    const runsQuery = {
      eq: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: {
          id: "rerun",
          stage_id: "stage-land",
          stage_slug: "land",
          status: "queued",
          created_at: "2026-07-12T06:00:00Z",
          updated_at: "2026-07-12T06:00:00Z",
        },
        error: null,
      }),
      order: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
    };
    const activeMembershipFilter = vi.fn().mockReturnThis();
    const factoryMemberQuery = {
      eq: vi.fn().mockReturnThis(),
      is: activeMembershipFilter,
      maybeSingle: vi.fn(async () =>
        activeMembershipFilter.mock.calls.some(
          ([column, value]) => column === "revoked_at" && value === null,
        )
          ? { data: { role: "manager" }, error: null }
          : { data: null, error: { code: "PGRST116" } },
      ),
      select: vi.fn().mockReturnThis(),
    };
    const from = vi.fn((table: string) => {
      if (table === "workspace_members") return memberQuery;
      if (table === "factory_members") return factoryMemberQuery;
      if (table === "pipeline_stages") return stageQuery;
      if (table === "sessions") {
        return {
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({
            data: {
              execute_pinned_definition: false,
              factory_definition_revision_id: null,
              factory_id: "factory-1",
              factory: { name: "Delivery factory" },
              pipeline_id: payload.session.pipelineId,
              workspace_id: payload.activity.workspaceId,
            },
            error: null,
          }),
          select: vi.fn().mockReturnThis(),
        };
      }
      if (table === "agent_runs") return runsQuery;
      throw new Error(`unexpected table ${table}`);
    });
    const rpc = vi.fn((functionName: string) =>
      Promise.resolve(
        functionName === "get_session_prompt_attachments"
          ? { data: [], error: null }
          : { data: payload, error: null },
      ),
    );

    mocked.createSupabaseServerClient.mockResolvedValue({ from, rpc });
    mocked.verifySupabaseAuthIdentity.mockResolvedValue(verifiedIdentity({ id: "user-1" }));

    const result = await loadSessionDetailPageData("acme-corp", "18", {
      factory: "another-factory",
    });

    expect(result.canReview).toBe(true);
    expect(result.factoryId).toBe("factory-1");
    expect(result.review.factoryName).toBe("Delivery factory");
    expect(result.review).not.toHaveProperty("factoryId");
    expect(result.review.retainedContent).toEqual({ canManage: true, erasedAt: null });
    expect(factoryMemberQuery.eq).toHaveBeenCalledWith("factory_id", "factory-1");
    expect(factoryMemberQuery.eq).toHaveBeenCalledWith("member_id", "member-1");
    expect(activeMembershipFilter).toHaveBeenCalledWith("revoked_at", null);
    expect(result.hasFailedRun).toBe(false);
    expect(result.failedStageSlug).toBeNull();
    expect(result.latestRun).toEqual({
      id: "rerun",
      stageId: "stage-land",
      status: "queued",
      createdAt: "2026-07-12T06:00:00Z",
      updatedAt: "2026-07-12T06:00:00Z",
    });
    expect(result.repository).toEqual({
      defaultBranch: "main",
      fullName: "acme/app",
      htmlUrl: "https://github.com/acme/app",
    });
    expect(JSON.stringify(result.review)).not.toContain("must-not-cross");
  });
});
