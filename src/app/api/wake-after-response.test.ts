import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting } from "@/lib/rate-limit";

const mocked = vi.hoisted(() => ({ after: vi.fn(), client: vi.fn(), wakeRequest: vi.fn() }));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocked.after,
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => mocked.client() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => mocked.client(),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user" }) }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async (id: string) => ({
    context: {
      currentMember: { id: "member", is_active: true, kind: "human", role: "owner" },
      supabase: mocked.client(),
      user: { id: "user" },
      workspace: { id, name: "Acme", slug: "acme" },
    },
    ok: true,
  }),
}));
vi.mock("@/features/wallie/server", () => ({ loadAttemptOrdinalForRun: async () => 1 }));
vi.mock("@/lib/pipeline/processor", () => import("@/lib/pipeline/approval"));
vi.mock("@/lib/pipeline/pr-readiness", () => ({ evaluateSessionPrReadiness: async () => null }));
vi.mock("@/lib/sessions/generate-title", () => ({ generateSessionTitle: async () => null }));
vi.mock("@/lib/factory-definitions/runtime-definition", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/factory-definitions/runtime-definition")>()),
  loadActiveFactoryExecution: async () => null,
}));
// Only the preconditions are replaced; every command that commits and wakes the worker is real.
vi.mock("@/lib/wallie/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallie/service")>();
  return {
    ...actual,
    assertSessionSandboxCapabilityReady: async () => undefined,
    loadSessionFirstRunPrerequisites: async () => ({
      agentConfig: { model: "gpt-5.5", provider: "codex" },
      vercelSandboxConnection: {
        connected: true,
        lastValidationError: null,
        projectId: null,
        projectName: null,
        status: "connected",
        teamId: null,
      },
    }),
    resolveQueuedRunConfig: async () => ({
      modelName: "gpt-5.5",
      modelProvider: "codex",
      runType: "code",
    }),
    retryWallieRun: (input: Parameters<typeof actual.retryWallieRun>[0]) =>
      actual.enqueueSessionJobWithRun({
        admin: mocked.client(),
        requestedByMemberId: input.requestedByMemberId,
        retryRunId: input.runId,
        runType: "code",
        session: { current_stage_id: ID, id: ID, workspace_id: ID },
        triggerType: "manual_retry",
        wake: input.wake,
      }),
  };
});

import { POST as retryRun } from "./agent-runs/[runId]/retry/route";
import { POST as sendBotMessage } from "./bots/[botId]/messages/route";
import { POST as retryBotTurn } from "./bots/[botId]/turns/[turnId]/retry/route";
import { POST as phaseAction } from "./sessions/[sessionId]/phase-action/route";
import { POST as answerSpecification } from "./sessions/[sessionId]/specification/route";
import { POST as createSession } from "./sessions/route";

const ID = "22222222-2222-4222-8222-222222222222";
const session = {
  archived_at: null,
  artifact_review_revision: 7,
  current_artifact_id: ID,
  current_artifact_version: 3,
  current_stage_id: ID,
  currentStage: { description: "", id: ID, name: "Plan", position: 1, slug: "plan" },
  execute_pinned_definition: false,
  factory_definition_revision_id: null,
  factory_id: ID,
  id: ID,
  phase_status: "awaiting_review",
  rejection_count: 0,
  specification_stage_id: ID,
  updated_at: "2026-12-01T00:00:00.000Z",
  workspace_id: ID,
};
const tables: Record<string, unknown[]> = {
  factories: [{ factory_members: [], id: ID, is_default: true, name: "Default", status: "active" }],
  github_repositories: [
    {
      default_branch: "main",
      default_programming_language: null,
      full_name: "acme/app",
      html_url: "https://github.com/acme/app",
      id: ID,
      is_archived: false,
      private: true,
    },
  ],
  pipeline_stages: [{ anyone_can_approve: true, id: ID, name: "Plan" }],
  session_specification_clarifications: [{ status: "pending" }],
  sessions: [session],
  workspace_members: [{ id: "member", role: "owner" }],
  workspace_onboarding: [{ selected_github_repository_id: ID, status: "completed" }],
  workspace_repository_profiles: [{ github_repository_id: ID }],
};
const receipts: Record<string, unknown> = {
  answer_session_specification_clarification_once: {
    clarification_id: ID,
    execution_exhausted: false,
    feedback_batch_id: ID,
    job_id: ID,
    replayed: false,
    run_id: ID,
  },
  approve_session_stage: [{ ...session, job_id: ID }],
  create_session_command_once: {
    job_id: ID,
    run_id: ID,
    session_id: ID,
    session_number: 7,
    workspace_slug: "acme",
  },
  enqueue_session_retry_with_checkpoint: [{ created: true, job_id: ID, run_id: null }],
  post_bot_message: {
    author: "user",
    body_md: "hi",
    created_at: "2026-12-19T10:00:00.000Z",
    id: ID,
    kind: "message",
    payload: {},
    request_id: ID,
    sequence: 7,
    turn_id: ID,
  },
  retry_bot_turn: {
    replayed: false,
    status: "queued",
    turn: {
      id: ID,
      queued_at: "2026-12-20T10:00:00.000Z",
      retry_of_turn_id: ID,
      status: "queued",
      updated_at: "2026-12-20T10:00:00.000Z",
    },
  },
  submit_session_follow_up_once: [{ ...session, job_id: ID, run_id: ID }],
};

let steps: string[];
let refusal: { code: string; message: string } | null;

function database() {
  return {
    from(table: string) {
      const rows = tables[table] ?? [];
      const one = async () => ({ data: rows[0] ?? null, error: null });
      const query: Record<string, unknown> = {
        maybeSingle: one,
        single: one,
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      for (const filter of ["eq", "in", "is", "limit", "order", "select"]) {
        query[filter] = () => query;
      }
      return query;
    },
    rpc(name: string) {
      steps.push(name);
      const answer = async () => ({ data: refusal ? null : receipts[name], error: refusal });
      return Object.assign(answer(), { single: answer });
    },
  };
}

const request = (body: unknown) =>
  new Request("http://localhost/api", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
const review = { artifactId: ID, stageId: ID, version: 3 };
const approve = () =>
  phaseAction(request({ ...review, action: "approve", expectedReviewRevision: 7 }), {
    params: Promise.resolve({ sessionId: ID }),
  });

const actions: Array<{ act: () => Promise<Response>; commit: string; name: string }> = [
  { act: approve, commit: "approve_session_stage", name: "approve" },
  {
    act: () =>
      phaseAction(request({ ...review, action: "reject", feedbackText: "Sharpen the scope." }), {
        params: Promise.resolve({ sessionId: ID }),
      }),
    commit: "submit_session_follow_up_once",
    name: "request changes",
  },
  {
    act: () =>
      answerSpecification(
        request({
          answer: "Yes.",
          artifactId: ID,
          artifactVersion: 3,
          clarificationId: ID,
          requestId: ID,
          reviewRevision: 7,
        }),
        { params: Promise.resolve({ sessionId: ID }) },
      ),
    commit: "answer_session_specification_clarification_once",
    name: "answer a clarification",
  },
  {
    act: () => createSession(request({ promptMd: "Add SSO", workspaceId: ID })),
    commit: "create_session_command_once",
    name: "create a session",
  },
  {
    act: () => retryRun(request({ workspaceId: ID }), { params: Promise.resolve({ runId: ID }) }),
    commit: "enqueue_session_retry_with_checkpoint",
    name: "retry a run",
  },
  {
    act: () =>
      sendBotMessage(request({ body: "hi", requestId: ID }), {
        params: Promise.resolve({ botId: ID }),
      }),
    commit: "post_bot_message",
    name: "send a bot message",
  },
  {
    act: () =>
      retryBotTurn(request({ requestId: ID }), {
        params: Promise.resolve({ botId: ID, turnId: ID }),
      }),
    commit: "retry_bot_turn",
    name: "retry a bot turn",
  },
];

let answerWake: () => void;

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  steps = [];
  refusal = null;
  mocked.client.mockImplementation(database);
  vi.stubEnv("WALLIE_WORKER_WAKE_URL", "https://worker.example/internal/wake");
  vi.stubEnv("WALLIE_WORKER_WAKE_SECRET", "s".repeat(32));
  mocked.wakeRequest.mockImplementation(() => {
    steps.push("wake");
    return new Promise<Response>((resolve) => {
      answerWake = () => resolve(new Response(null, { status: 202 }));
    });
  });
  vi.stubGlobal("fetch", mocked.wakeRequest);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("worker wake after the response", () => {
  it.each(actions)(
    "$name responds while the wake it started after its commit is still unanswered",
    async ({ act, commit }) => {
      const response = await act();

      expect(response.ok).toBe(true);
      expect(steps).toEqual([commit, "wake"]);
      // The runtime holds the running request itself, not a callback that would start it later.
      expect(mocked.after).toHaveBeenCalledOnce();
      const kept: unknown = mocked.after.mock.calls[0]![0];
      expect(kept).toBeInstanceOf(Promise);
      let finished = false;
      void (kept as Promise<void>).then(() => (finished = true));
      await new Promise((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
      answerWake();
      await kept;
    },
  );

  it.each(actions)("$name wakes nothing when its commit is refused", async ({ act, commit }) => {
    refusal = { code: "40001", message: "changed" };
    // The run retry route rethrows an unexpected database error instead of answering it.
    const response = await act().catch(() => null);
    expect(response?.ok ?? false).toBe(false);
    expect(steps).toEqual([commit]);
    expect(mocked.after).not.toHaveBeenCalled();
  });

  it("waits for the wake when no request can keep it alive", async () => {
    mocked.after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    let responded = false;
    const response = approve().then((value) => {
      responded = true;
      return value;
    });
    await vi.waitFor(() => expect(steps).toContain("wake"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(responded).toBe(false);
    answerWake();
    expect((await response).ok).toBe(true);
    expect(steps.filter((step) => step === "wake")).toHaveLength(1);
  });

  it("keeps a failed wake out of the response and the kept promise", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocked.wakeRequest.mockRejectedValue(new Error("offline"));
    expect((await approve()).ok).toBe(true);
    await expect(mocked.after.mock.calls[0]![0]).resolves.toBeUndefined();
  });
});

describe("commands without a wake argument", () => {
  it("wait for the wake, as the worker's own approvals do", async () => {
    const { handleApproval } = await import("@/lib/pipeline/approval");
    let approved = false;
    const approval = handleApproval({
      approverMemberId: "member",
      expectedArtifactId: ID,
      expectedReviewRevision: 7,
      expectedStageId: ID,
      expectedWorkspaceId: ID,
      sessionId: ID,
      version: 3,
    }).then((result) => {
      approved = true;
      return result;
    });
    await vi.waitFor(() => expect(steps).toContain("wake"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(approved).toBe(false);
    answerWake();
    expect((await approval).success).toBe(true);
    expect(mocked.after).not.toHaveBeenCalled();
  });
});
