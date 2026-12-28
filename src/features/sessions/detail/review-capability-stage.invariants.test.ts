import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RecoveryDeferredError } from "@/features/wallie/realtime-recovery";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  loadSessionReviewCapabilities: vi.fn(),
}));

vi.mock("@/features/sessions/detail/review-capabilities", () => ({
  loadSessionReviewCapabilities: mocked.loadSessionReviewCapabilities,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "@/app/api/sessions/[sessionId]/review-capabilities/route";

import { loadSessionRecoverySnapshot } from "./recovery-snapshot";
import type { SessionDetailRpcPayload } from "./review-data";

type Client = Parameters<typeof loadSessionRecoverySnapshot>[0]["supabase"];

function pageAt(currentStageId: string): SessionDetailRpcPayload {
  return {
    activity: {
      repository: null,
      sessionGithubRepositoryId: null,
      sessionId: "51000000-0000-4000-8000-000000000001",
      workspaceId: "ws-1",
    },
    creatorDisplayName: null,
    session: {
      archivedAt: null,
      artifacts: [],
      createdAt: "2026-12-01T10:00:00Z",
      currentArtifactVersion: 1,
      currentStageId,
      currentStageSlug: currentStageId,
      id: "51000000-0000-4000-8000-000000000001",
      linearIssueId: null,
      linearIssueUrl: null,
      number: 7,
      phaseCompletions: [],
      phaseStatus: "awaiting_review",
      pipeline: { stages: [] },
      promptMd: "Task",
      pullRequests: [],
      title: "Session",
      updatedAt: "2026-12-01T11:00:00Z",
    },
    workspaceSlug: "acme",
  };
}

describe("session recovery and its capabilities endpoint", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Fix: 7dbb853a (#440)
  it("pair approval rights only with the stage they were computed for, whichever stage each read saw", async () => {
    const stage = fc.constantFrom("stage-1", "stage-2", "stage-3");
    const rights = fc.record({
      "stage-1": fc.boolean(),
      "stage-2": fc.boolean(),
      "stage-3": fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(stage, stage, rights, async (onPage, atEndpoint, canApprove) => {
        mocked.loadSessionReviewCapabilities.mockImplementation(
          async ({ stageId }: { stageId: keyof typeof canApprove }) => ({
            canApprove: canApprove[stageId],
            failedStageSlug: null,
            hasFailedRun: false,
            latestRun: null,
          }),
        );
        const session = {
          current_stage_id: atEndpoint,
          id: "51000000-0000-4000-8000-000000000001",
          workspace_id: "ws-1",
        };
        const query = {
          eq: () => query,
          maybeSingle: async () => ({ data: session, error: null }),
          select: () => query,
        };
        mocked.createSupabaseServerClient.mockResolvedValue({ from: () => query });
        vi.stubGlobal("fetch", (path: string) =>
          GET(new Request(new URL(path, "http://localhost")), {
            params: Promise.resolve({ sessionId: "51000000-0000-4000-8000-000000000001" }),
          }),
        );
        const recovered = await loadSessionRecoverySnapshot({
          sessionId: "51000000-0000-4000-8000-000000000001",
          sessionNumber: 7,
          signal: new AbortController().signal,
          supabase: {
            rpc: (name: string) => ({
              abortSignal: async () => ({
                data: name === "get_session_prompt_attachments" ? [] : pageAt(onPage),
                error: null,
              }),
            }),
          } as unknown as Client,
          workspaceSlug: "acme",
        }).then(
          (snapshot) => ({
            canApprove: snapshot.canApprove,
            stageId: snapshot.review.session.currentStageId,
          }),
          (error: Error) => (error instanceof RecoveryDeferredError ? "retry" : error.message),
        );
        expect({ atEndpoint, canApprove, onPage, recovered }).toEqual({
          atEndpoint,
          canApprove,
          onPage,
          recovered:
            onPage === atEndpoint ? { canApprove: canApprove[onPage], stageId: onPage } : "retry",
        });
      }),
      { numRuns: 100 },
    );
  });
});
