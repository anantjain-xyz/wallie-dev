import type { PostgrestError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Tables } from "@/lib/supabase/database.types";
import {
  assertSessionFactoryCredentialReady,
  assertSessionFirstRunReady,
  cancelWallieRun,
  createSessionWithFirstJob,
  enqueueSessionJobWithRun,
  loadPinnedSessionJobGitInput,
  pinSessionJobGitInput,
  resolveQueuedRunConfig,
  retryWallieRun,
} from "@/lib/wallie/service";
import type { RoutedFactoryExecution } from "@/lib/model-routing/execution";
import { SandboxCapabilityCheckStaleError } from "@/lib/sandbox-capabilities/readiness";

describe("factory credential readiness", () => {
  const context = { workspaceId: "workspace", factoryId: "factory" };
  const definition = {
    executionGrant: { id: "grant", version: 2 },
    credentialBindingId: "binding",
    implementationAgent: { agentId: "agent" },
    agent: { provider: "codex", model: "gpt-5.5" },
    sandboxProvider: "vercel",
  } as Parameters<typeof assertSessionFactoryCredentialReady>[0]["definition"];

  it("checks only the pinned tuple for a grant-backed run", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "ready", error: null });
    const admin = { rpc } as never;
    await assertSessionFactoryCredentialReady({ ...context, admin, definition: null });
    expect(rpc).not.toHaveBeenCalled();
    await assertSessionFactoryCredentialReady({ ...context, admin, definition });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("check_factory_credential_binding", {
      p_workspace_id: "workspace",
      p_factory_id: "factory",
      p_binding_id: "binding",
      p_execution_grant_id: "grant",
      p_execution_grant_version: 2,
      p_factory_agent_id: "agent",
      p_agent_provider: "codex",
      p_agent_model: "gpt-5.5",
    });
  });

  it.each(["missing", "revoked", "grant_unavailable"])(
    "blocks when the binding is %s",
    async (data) => {
      const admin = { rpc: vi.fn().mockResolvedValue({ data, error: null }) } as never;
      await expect(
        assertSessionFactoryCredentialReady({ ...context, admin, definition }),
      ).rejects.toMatchObject({
        code: "factory_credential_unavailable",
        statusCode: 422,
      });
    },
  );
});

const stageRouted = {
  version: 1,
  configuration: {
    agentId: "7d000000-0000-4000-8000-000000000006",
    definitionRevisionId: "7d000000-0000-4000-8000-000000000001",
    experimentId: "7d000000-0000-4000-8000-000000000002",
    qualificationId: "7d000000-0000-4000-8000-000000000003",
    modelKey: "openai/gpt-4.1-2025-04-14",
    harness: "codex",
    workerRuntime: "node",
  },
  benchmarkCandidateKey: "a".repeat(64),
  definitionDigest: "b".repeat(64),
  modelName: "gpt-4.1-2025-04-14",
  effort: "medium",
  sandboxProvider: "vercel",
  sandboxConnectionRevision: "7d000000-0000-4000-8000-000000000004",
  credentialBindingId: "7d000000-0000-4000-8000-000000000007",
  implementationAgent: {
    agentId: "7d000000-0000-4000-8000-000000000006",
    promptRevisionId: "7d000000-0000-4000-8000-000000000005",
    promptSha256: "c".repeat(64),
  },
} satisfies RoutedFactoryExecution;

// plan and review run on the definition agent, build on its own runtime.
const stagedDefinition = {
  executionGrant: { id: "grant", version: 2 },
  credentialBindingId: "binding",
  implementationAgent: { agentId: "agent" },
  agent: { provider: "claude-code", model: "claude-sonnet-4-5" },
  sandboxProvider: "vercel",
  stages: [
    { id: "plan", slug: "plan" },
    { id: "build", slug: "build", agent: { provider: "codex", model: "gpt-5.5", effort: null } },
    { id: "review", slug: "review" },
  ],
} as unknown as NonNullable<
  Parameters<typeof assertSessionFactoryCredentialReady>[0]["definition"]
>;

describe("stage-scoped factory credential readiness", () => {
  const checkedRuntimes = async (
    routing: Parameters<typeof assertSessionFactoryCredentialReady>[0]["routing"],
  ) => {
    const rpc = vi.fn().mockResolvedValue({ data: "ready", error: null });
    await assertSessionFactoryCredentialReady({
      admin: { rpc } as never,
      definition: stagedDefinition,
      factoryId: "factory",
      routing,
      workspaceId: "workspace",
    });
    return rpc.mock.calls.map(([, args]) => `${args.p_agent_provider}/${args.p_agent_model}`);
  };

  it("checks every stage runtime when nothing is routed", async () => {
    await expect(checkedRuntimes(null)).resolves.toEqual([
      "claude-code/claude-sonnet-4-5",
      "codex/gpt-5.5",
    ]);
  });

  it("skips stage runtimes only under a session-wide routed execution", async () => {
    await expect(checkedRuntimes(stageRouted)).resolves.toEqual(["codex/gpt-4.1-2025-04-14"]);
  });

  it("skips a stage runtime only for stages whose own routed execution is non-null", async () => {
    // build is routed, so its own runtime is never executed; plan is not.
    await expect(
      checkedRuntimes((stageId) => (stageId === "build" ? stageRouted : null)),
    ).resolves.toEqual(["claude-code/claude-sonnet-4-5", "codex/gpt-4.1-2025-04-14"]);
    // plan is routed but build is not: build's runtime and plan's routed one.
    await expect(
      checkedRuntimes((stageId) => (stageId === "plan" ? stageRouted : null)),
    ).resolves.toEqual([
      "claude-code/claude-sonnet-4-5",
      "codex/gpt-5.5",
      "codex/gpt-4.1-2025-04-14",
    ]);
  });
});

const mocks = vi.hoisted(() => ({
  assertCurrentSandboxCapabilityCheck: vi.fn(),
  loadPinnedFactoryExecution: vi.fn(),
  loadPinnedFactoryRepositoryId: vi.fn(),
  loadWorkspaceSandboxOverview: vi.fn(),
  resolveSandboxImplementation: vi.fn(() => "vercel"),
}));

vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadPinnedFactoryExecution: mocks.loadPinnedFactoryExecution,
  loadPinnedFactoryRepositoryId: mocks.loadPinnedFactoryRepositoryId,
}));

vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxOverview: mocks.loadWorkspaceSandboxOverview,
}));

vi.mock("@/lib/sandbox", () => ({
  resolveSandboxImplementation: mocks.resolveSandboxImplementation,
}));

vi.mock("@/lib/sandbox-capabilities/readiness", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sandbox-capabilities/readiness")>(
    "@/lib/sandbox-capabilities/readiness",
  );
  return {
    ...actual,
    assertCurrentSandboxCapabilityCheck: mocks.assertCurrentSandboxCapabilityCheck,
  };
});

beforeEach(() => {
  mocks.assertCurrentSandboxCapabilityCheck.mockReset();
  mocks.assertCurrentSandboxCapabilityCheck.mockResolvedValue(undefined);
  mocks.loadPinnedFactoryExecution.mockReset().mockResolvedValue(null);
  mocks.loadPinnedFactoryRepositoryId.mockReset();
  mocks.loadWorkspaceSandboxOverview.mockReset();
  mocks.resolveSandboxImplementation.mockReset();
  mocks.resolveSandboxImplementation.mockReturnValue("vercel");
  mocks.loadWorkspaceSandboxOverview.mockResolvedValue({
    activeProvider: "vercel",
    connections: {
      daytona: null,
      e2b: null,
      vercel: {
        connectionRevision: "revision-1",
        lastValidatedAt: baseTimestamp,
        lastValidationError: null,
        projectId: "prj_123",
        projectName: "wallie-sandboxes",
        status: "connected",
        teamId: "team_123",
        tokenPreview: "verc...1234",
        updatedAt: baseTimestamp,
        workspaceId: "ws-1",
      },
    },
    enabledProviders: ["vercel", "e2b", "daytona"],
    revision: 1,
    updatedAt: baseTimestamp,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("resolveQueuedRunConfig stage routing", () => {
  function routedAdmin() {
    const rpc = vi.fn(async (_fn: string, args: { p_stage_id?: string }) => ({
      // Stage scope: only plan carries a routing decision.
      data: args.p_stage_id === "plan" ? stageRouted : null,
      error: null,
    }));
    const builder = {
      eq: () => builder,
      maybeSingle: async () => ({
        data: {
          current_stage_id: "plan",
          execute_pinned_definition: true,
          factory_definition_revision_id: "revision",
          factory_id: "factory",
          workspace_id: "ws-1",
        },
        error: null,
      }),
    };
    return { admin: { from: () => ({ select: () => builder }), rpc } as never, rpc };
  }

  it.each([
    ["the current stage", undefined, "plan", "codex/gpt-4.1-2025-04-14"],
    ["a stage id", { stageId: "build" }, "build", "codex/gpt-5.5"],
    ["a stage slug", { stageSlug: "review" }, "review", "claude-code/claude-sonnet-4-5"],
    ["the stage after a stage", { afterStageId: "plan" }, "build", "codex/gpt-5.5"],
    ["the stage after the current one", "after-current", "build", "codex/gpt-5.5"],
  ] as const)("requests routing for %s", async (_label, stage, stageId, runtime) => {
    mocks.loadPinnedFactoryExecution.mockResolvedValue({
      ...stagedDefinition,
      modelRouting: {},
    });
    const { admin, rpc } = routedAdmin();

    const config = await resolveQueuedRunConfig(
      admin,
      { id: "session-1", workspace_id: "ws-1" },
      stage === undefined ? {} : { stage },
    );

    expect(rpc).toHaveBeenCalledExactlyOnceWith("get_session_factory_routing_execution", {
      p_workspace_id: "ws-1",
      p_factory_id: "factory",
      p_session_id: "session-1",
      p_stage_id: stageId,
    });
    expect(`${config.modelProvider}/${config.modelName}`).toBe(runtime);
  });
});

describe("wallie service helpers", () => {
  it("creates a session and its first job with one RPC mutation", async () => {
    const rpc = vi.fn(() => ({
      single: async () => ({
        data: {
          job_id: "job-1",
          run_id: "run-1",
          session_id: "session-1",
          session_number: 42,
          workspace_slug: "acme",
        },
        error: null,
      }),
    }));

    const result = await createSessionWithFirstJob({
      admin: { rpc } as unknown as NonNullable<
        Parameters<typeof createSessionWithFirstJob>[0]["admin"]
      >,
      creatorMemberId: "member-1",
      githubRepositoryId: null,
      linearIssueId: null,
      linearIssueUrl: null,
      modelName: "gpt-5.5",
      modelProvider: "codex",
      promptMd: "Create it atomically.",
      selectedStageIds: ["stage-build", "stage-land"],
      title: "Atomic create",
      workspaceId: "workspace-1",
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("create_session_with_first_job_and_attachments", {
      agent_model_name: "gpt-5.5",
      agent_model_provider: "codex",
      creator_member_id: "member-1",
      selected_pipeline_id: undefined,
      selected_stage_ids: ["stage-build", "stage-land"],
      session_attachment_ids: [],
      session_github_repository_id: undefined,
      session_linear_issue_id: undefined,
      session_linear_issue_url: undefined,
      session_prompt_md: "Create it atomically.",
      session_title: "Atomic create",
      target_workspace_id: "workspace-1",
    });
    expect(result).toEqual({
      jobId: "job-1",
      number: 42,
      runId: "run-1",
      sessionId: "session-1",
      workspaceSlug: "acme",
    });
  });

  it("forwards plan auto-approval to the browser creation command", async () => {
    const rpc = vi.fn(() => ({
      single: async () => ({
        data: {
          job_id: "job-1",
          run_id: "run-1",
          session_id: "session-1",
          session_number: 42,
          workspace_slug: "acme",
        },
        error: null,
      }),
    }));
    const digest = "b".repeat(64);
    await createSessionWithFirstJob({
      admin: { rpc } as unknown as NonNullable<
        Parameters<typeof createSessionWithFirstJob>[0]["admin"]
      >,
      autoApprovePlanStage: true,
      commandFactoryId: "factory-1",
      creationRequest: { id: "request-1", fingerprint: "fingerprint-1" },
      creatorMemberId: "member-1",
      factoryDefinitionDigest: digest,
      githubRepositoryId: "repository-1",
      linearIssueId: null,
      linearIssueUrl: null,
      modelName: "gpt-5.5",
      modelProvider: "codex",
      promptMd: "Plan it and build.",
      selectedStageIds: ["stage-plan", "stage-build"],
      title: "Auto plan",
      workspaceId: "workspace-1",
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "create_session_command_once",
      expect.objectContaining({
        auto_approve_plan_stage: true,
        draft_specification: undefined,
        target_factory_id: "factory-1",
      }),
    );
  });

  it("commits the exact one-task override with the ordinary creation request", async () => {
    const rpc = vi.fn(() => ({
      single: async () => ({
        data: {
          job_id: "job-1",
          run_id: "run-1",
          session_id: "session-1",
          session_number: 42,
          workspace_slug: "acme",
        },
        error: null,
      }),
    }));
    const routingOverride = {
      expectedActivationNumber: 7,
      ruleId: "54200000-0001-4000-8000-000000000015",
      target: "rule_fallback",
      reason: "Use the reviewed backup.",
    } as const;
    const digest = "a".repeat(64);
    await createSessionWithFirstJob({
      admin: { rpc } as unknown as NonNullable<
        Parameters<typeof createSessionWithFirstJob>[0]["admin"]
      >,
      commandFactoryId: "factory-1",
      creationRequest: { id: "request-1", fingerprint: "fingerprint-1" },
      creatorMemberId: "member-1",
      factoryDefinitionDigest: digest,
      githubRepositoryId: "repository-1",
      linearIssueId: null,
      linearIssueUrl: null,
      modelName: "gpt-5.5",
      modelProvider: "codex",
      promptMd: "Verify reviewed routing.",
      routingOverride,
      selectedStageIds: ["stage-build"],
      title: "Check override",
      workspaceId: "workspace-1",
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "create_session_command_with_routing_override",
      expect.objectContaining({
        creator_member_id: "member-1",
        expected_factory_definition_digest: digest,
        p_routing_override: routingOverride,
        selected_stage_ids: ["stage-build"],
        session_github_repository_id: "repository-1",
        target_factory_id: "factory-1",
        target_request_hash: "fingerprint-1",
        target_request_id: "request-1",
        target_workspace_id: "workspace-1",
      }),
    );
  });

  it("blocks first-run prep when the resolved repository is archived", () => {
    expect(() =>
      assertSessionFirstRunReady({
        agentConfig: { effort: "xhigh", model: "gpt-5.5", provider: "codex" },
        repository: {
          defaultBranch: "main",
          defaultProgrammingLanguage: "TypeScript",
          fullName: "acme/archived",
          htmlUrl: "https://github.com/acme/archived",
          id: "repo-archived",
          isArchived: true,
          isPrivate: false,
        },
        vercelSandboxConnection: {
          connected: true,
          lastValidationError: null,
          projectId: "prj_123",
          projectName: "wallie-sandboxes",
          status: "connected",
          teamId: "team_123",
        },
      }),
    ).toThrow(/archived repository/i);
  });
});

describe("generation Git input receipts", () => {
  const sha = "b".repeat(40);
  const ref = `refs/heads/wallie/checkpoints/accepted-run/${sha}`;
  const row: Tables<"session_job_git_inputs"> = {
    job_id: "job-1",
    session_id: "session-1",
    workspace_id: "workspace-1",
    repository_id: "repository-1",
    repository_full_name: "acme/app",
    initial_base_sha: "a".repeat(40),
    input_sha: sha,
    input_ref: ref,
    source_checkpoint_run_id: "accepted-run",
    base_branch: "saved-default",
    pinned_run_id: null,
    pinned_attempt_count: null,
    created_at: "2026-11-05T12:00:00.000Z",
  };

  function inputAdmin(input: { row?: Record<string, unknown>; error?: unknown } = {}) {
    const filters = new Map<string, unknown>();
    const selected: Record<string, unknown> = input.row ?? row;
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((key: string, value: unknown) => {
        filters.set(key, value);
        return query;
      }),
      maybeSingle: vi.fn(async () => ({
        data: [...filters].every(([key, value]) => selected[key] === value)
          ? { ...selected }
          : null,
        error: input.error ?? null,
      })),
    };
    const from = vi.fn(() => query);
    const admin = { from } as unknown as Parameters<
      typeof loadPinnedSessionJobGitInput
    >[0]["admin"];
    return { admin, query, from };
  }

  it("loads queued preselection before a run has bound it while preserving retained-ref provenance", async () => {
    const { admin, from, query } = inputAdmin();
    expect(
      await loadPinnedSessionJobGitInput({
        admin,
        jobId: "job-1",
        sessionId: "session-1",
        workspaceId: "workspace-1",
      }),
    ).toEqual(row);
    expect(from).toHaveBeenCalledExactlyOnceWith("session_job_git_inputs");
    expect(query.eq.mock.calls).toEqual([
      ["job_id", "job-1"],
      ["session_id", "session-1"],
      ["workspace_id", "workspace-1"],
    ]);
    expect(query.maybeSingle).toHaveBeenCalledOnce();
  });

  it.each([
    { job_id: "another-job" },
    { session_id: "another-session" },
    { workspace_id: "another-workspace" },
  ])("does not load another generation's selected input (%j)", async (identity) => {
    const { admin } = inputAdmin({ row: { ...row, ...identity } });
    expect(
      await loadPinnedSessionJobGitInput({
        admin,
        jobId: "job-1",
        sessionId: "session-1",
        workspaceId: "workspace-1",
      }),
    ).toBeNull();
  });

  it("propagates preselection read failures so execution cannot bootstrap a moving default instead", async () => {
    const error = { message: "Git input read unavailable" };
    const { admin } = inputAdmin({ error });
    await expect(
      loadPinnedSessionJobGitInput({
        admin,
        jobId: "job-1",
        sessionId: "session-1",
        workspaceId: "workspace-1",
      }),
    ).rejects.toBe(error);
  });

  it("preserves the owned pin receipt's selected SHA, retained ref and source provenance", async () => {
    const pinned = { ...row, pinned_run_id: "current-run", pinned_attempt_count: 3 };
    const reply = Promise.resolve({ data: [pinned], error: null });
    const abortSignal = vi.fn(() => reply);
    const rpc = vi.fn(() => Object.assign(reply, { abortSignal }));
    const signal = new AbortController().signal;
    const result = await pinSessionJobGitInput({
      admin: { rpc } as unknown as Parameters<typeof pinSessionJobGitInput>[0]["admin"],
      jobId: "job-1",
      attemptCount: 3,
      runId: "current-run",
      repositoryId: "repository-1",
      baseBranch: "saved-default",
      observedSha: sha,
      signal,
    });
    expect(result).toEqual(pinned);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("pin_session_job_git_input", {
      p_job_id: "job-1",
      p_attempt_count: 3,
      p_run_id: "current-run",
      p_repository_id: "repository-1",
      p_base_branch: "saved-default",
      p_observed_sha: sha,
    });
    expect(abortSignal).toHaveBeenCalledExactlyOnceWith(signal);
  });

  it("propagates an authoritative pin mismatch instead of accepting the wrong restored checkout", async () => {
    const error = {
      code: "23514",
      message: "Observed Git input does not match the selected checkpoint.",
    };
    const rpc = vi.fn().mockResolvedValue({ data: [], error });
    await expect(
      pinSessionJobGitInput({
        admin: { rpc } as unknown as Parameters<typeof pinSessionJobGitInput>[0]["admin"],
        jobId: "job-1",
        attemptCount: 2,
        runId: "wrong-checkout-run",
        repositoryId: "repository-1",
        baseBranch: "saved-default",
        observedSha: "f".repeat(40),
      }),
    ).rejects.toBe(error);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("returns no pin when the database rejects stale execution ownership", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    expect(
      await pinSessionJobGitInput({
        admin: { rpc } as unknown as Parameters<typeof pinSessionJobGitInput>[0]["admin"],
        jobId: "job-1",
        attemptCount: 1,
        runId: "old-run",
        repositoryId: "repository-1",
        baseBranch: "saved-default",
        observedSha: sha,
      }),
    ).toBeNull();
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("does not issue a pin for a canceled invocation", async () => {
    const rpc = vi.fn();
    const controller = new AbortController();
    controller.abort(new Error("Generation canceled"));
    await expect(
      pinSessionJobGitInput({
        admin: { rpc } as unknown as Parameters<typeof pinSessionJobGitInput>[0]["admin"],
        jobId: "job-1",
        attemptCount: 1,
        runId: "old-run",
        repositoryId: "repository-1",
        baseBranch: "saved-default",
        observedSha: sha,
        signal: controller.signal,
      }),
    ).rejects.toThrow("Generation canceled");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a late owned pin receipt after the invocation loses cancellation ownership", async () => {
    const controller = new AbortController();
    const rpc = vi.fn(() => ({
      abortSignal: vi.fn(async () => {
        controller.abort(new Error("Attempt replaced during pinning"));
        return {
          data: [{ ...row, pinned_run_id: "old-run", pinned_attempt_count: 1 }],
          error: null,
        };
      }),
    }));
    await expect(
      pinSessionJobGitInput({
        admin: { rpc } as unknown as Parameters<typeof pinSessionJobGitInput>[0]["admin"],
        jobId: "job-1",
        attemptCount: 1,
        runId: "old-run",
        repositoryId: "repository-1",
        baseBranch: "saved-default",
        observedSha: sha,
        signal: controller.signal,
      }),
    ).rejects.toThrow("Attempt replaced during pinning");
    expect(rpc).toHaveBeenCalledOnce();
  });
});

// ---- retry enqueue path: regression for WAL-3 ---------------------------
//
// The queued `agent_runs` row used to be stamped with the literal placeholder
// "wallie-control-plane-stub". Here we drive the public retry path with a
// fake admin/server client and assert the RPC receives the model the
// workspace has configured.

interface AgentConfigRow {
  key: string;
  value_json: unknown;
}

type AgentRunRow = Tables<"agent_runs">;
type QueryResult = Promise<{ data: unknown; error: PostgrestError | null }>;
type QueryBuilder = {
  abortSignal: (signal: AbortSignal) => QueryBuilder;
  eq: (column: string, value: unknown) => QueryBuilder;
  in: (column: string, value: unknown) => QueryBuilder;
  limit: (count: number) => QueryBuilder;
  maybeSingle: () => QueryResult;
  order: (column: string, options?: unknown) => QueryBuilder;
};

const baseTimestamp = "2026-01-01T00:00:00.000Z";

function buildAgentRunRow(overrides: Partial<AgentRunRow> = {}): AgentRunRow {
  return {
    agent_id: "implementation-agent-1",
    agent_job_id: "job-1",
    agent_prompt_revision_id: "implementation-prompt-1",
    attempt_count: null,
    branch_name: null,
    cost_provenance: "unavailable",
    created_at: baseTimestamp,
    execution_policy_revision_id: null,
    finished_at: null,
    id: "run-1",
    input_tokens: null,
    last_activity_at: null,
    model_name: "claude-sonnet-4-20250514",
    model_provider: "claude-code",
    output_tokens: null,
    run_type: "project",
    source_recovery_required: false,
    sandbox_id: null,
    sandbox_provider: null,
    sandbox_connection_revision: null,
    sandbox_vercel_project_id: null,
    sandbox_vercel_team_id: null,
    session_id: "sess-1",
    started_at: null,
    stage_id: null,
    stage_name: null,
    stage_slug: null,
    status: "queued",
    total_cost_usd: null,
    token_provenance: "unavailable",
    triggered_by_member_id: "mem-1",
    updated_at: baseTimestamp,
    usage_estimation_revision: null,
    usage_recorded_at: null,
    usage_finalized_at: null,
    usage_unavailable_reason: null,
    workspace_id: "ws-1",
    ...overrides,
  };
}

function createMaybeSingleQuery(
  resolve: (filters: Map<string, unknown>, signal: AbortSignal | undefined) => QueryResult,
): QueryBuilder {
  const filters = new Map<string, unknown>();
  let signal: AbortSignal | undefined;
  const builder: QueryBuilder = {
    abortSignal: (nextSignal) => {
      signal = nextSignal;
      return builder;
    },
    eq: (column, value) => {
      filters.set(column, value);
      return builder;
    },
    in: (column, value) => {
      filters.set(column, value);
      return builder;
    },
    limit: () => builder,
    maybeSingle: () => resolve(filters, signal),
    order: () => builder,
  };

  return builder;
}

function buildSupabaseMocks(opts: {
  agentConfig: AgentConfigRow[];
  activeRunForSession?: AgentRunRow | null;
  archivedAt?: string | null;
  phaseStatus?: Tables<"sessions">["phase_status"];
  enqueueCalls: Array<Record<string, unknown>>;
  enqueueError?: PostgrestError | null;
  enqueueReceipt?: { created: boolean; job_id: string | null; run_id: string | null };
  receiptRun?: AgentRunRow | null;
  existingRun?: AgentRunRow | null;
  primaryRepositoryId?: string | null;
  humanCredentialStatus?: string;
  repositories?: Array<{
    default_branch?: string | null;
    default_programming_language?: string | null;
    factory_id?: string;
    full_name: string;
    github_installation_id?: string;
    html_url?: string;
    id: string;
    is_archived?: boolean;
    private?: boolean;
    workspace_id?: string;
  }>;
  loadRunByJobId?: (
    signal: AbortSignal | undefined,
  ) => Promise<AgentRunRow | null> | AgentRunRow | null;
}) {
  const sessionRow = {
    archived_at: opts.archivedAt ?? null,
    current_stage_id: "stage-product",
    creator_member_id: "original-owner",
    factory_id: "factory-1",
    github_repository_id: null,
    id: "sess-1",
    workspace_id: "ws-1",
    number: 1,
    phase_status: opts.phaseStatus ?? "rejected",
    title: "Add SSO",
    prompt_md: "Add SSO via Google Workspace",
    created_at: baseTimestamp,
  };

  const existingRun =
    opts.existingRun === undefined
      ? buildAgentRunRow({ finished_at: baseTimestamp, status: "error" })
      : opts.existingRun;
  const supabase = {
    from: (table: string) => {
      if (table === "agent_runs") {
        return {
          select: () =>
            createMaybeSingleQuery((filters) =>
              Promise.resolve({
                data: existingRun?.id === filters.get("id") ? existingRun : null,
                error: null,
              }),
            ),
        };
      }
      if (table === "sessions") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: sessionRow, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "session_pull_requests") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({ data: null, error: null }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`unexpected supabase table: ${table}`);
    },
  };

  let queuedRun: AgentRunRow | null | undefined;
  let receiptRunId: string | null = null;
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "check_session_agent_credential") {
      return { data: opts.humanCredentialStatus ?? "ready", error: null };
    }
    if (name !== "enqueue_session_job_with_run" && name !== "enqueue_session_retry_with_checkpoint")
      throw new Error(`unexpected RPC: ${name}`);
    opts.enqueueCalls.push(args);
    if (opts.enqueueError) return { data: null, error: opts.enqueueError };
    const receipt = opts.enqueueReceipt ?? {
      created: true,
      job_id: "job-queued",
      run_id: "run-queued",
    };
    receiptRunId = receipt.run_id;
    if (receipt.run_id) {
      queuedRun =
        opts.receiptRun === undefined
          ? buildAgentRunRow({ agent_job_id: receipt.job_id, id: receipt.run_id })
          : opts.receiptRun;
    }
    return { data: [receipt], error: null };
  });

  const admin = {
    rpc,
    from: (table: string) => {
      if (table === "sessions") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: sessionRow, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "agent_runs") {
        return {
          select: () =>
            createMaybeSingleQuery(async (filters, signal) => {
              if (filters.has("agent_job_id")) {
                return {
                  data: opts.loadRunByJobId ? await opts.loadRunByJobId(signal) : null,
                  error: null,
                };
              }

              if (filters.has("id")) {
                return {
                  data: receiptRunId === filters.get("id") ? (queuedRun ?? null) : existingRun,
                  error: null,
                };
              }

              return { data: opts.activeRunForSession ?? null, error: null };
            }),
        };
      }
      if (table === "session_pull_requests") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({ data: null, error: null }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "workspace_repository_profiles") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: opts.primaryRepositoryId
                    ? { github_repository_id: opts.primaryRepositoryId }
                    : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "workspace_onboarding") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      }
      if (table === "github_repositories") {
        return {
          select: () => {
            const filters = new Map<string, unknown>();
            const builder = {
              eq: (column: string, value: unknown) => {
                filters.set(column, value);
                return builder;
              },
              maybeSingle: async () => {
                const row = (opts.repositories ?? []).find(
                  (candidate) =>
                    candidate.id === filters.get("id") &&
                    (candidate.workspace_id ?? "ws-1") === filters.get("workspace_id") &&
                    (candidate.factory_id ?? "factory-1") === filters.get("factory_id"),
                );

                return {
                  data: row
                    ? {
                        default_branch: row.default_branch ?? "main",
                        default_programming_language: row.default_programming_language ?? null,
                        full_name: row.full_name,
                        github_installation_id: row.github_installation_id ?? "ghi-1",
                        html_url: row.html_url ?? `https://github.com/${row.full_name}`,
                        id: row.id,
                        is_archived: Boolean(row.is_archived),
                        private: Boolean(row.private),
                      }
                    : null,
                  error: null,
                };
              },
            };
            return builder;
          },
        };
      }
      if (table === "workspace_agent_config") {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({ data: opts.agentConfig, error: null }),
            }),
          }),
        };
      }
      throw new Error(`unexpected admin table: ${table}`);
    },
  };

  return {
    rpc,
    admin: admin as unknown as Parameters<typeof retryWallieRun>[0]["admin"],
    supabase: supabase as unknown as Parameters<typeof retryWallieRun>[0]["supabase"],
  };
}

describe("authenticated run actions", () => {
  it.each([
    ["cancel", cancelWallieRun],
    ["retry", retryWallieRun],
  ])("checks run visibility before privileged work for %s", async (_name, action) => {
    const { supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls: [],
      existingRun: null,
    });
    const admin = { from: vi.fn(), rpc: vi.fn() };

    await expect(
      action({
        admin: admin as never,
        requestedByMemberId: "mem-1",
        runId: "run-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({ code: "run_not_found", statusCode: 404 });
    expect(admin.from).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("returns an authorized terminal run without cancelling session work", async () => {
    const run = buildAgentRunRow({ finished_at: baseTimestamp, status: "error" });
    const { admin, rpc, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls: [],
      existingRun: run,
    });

    await expect(
      cancelWallieRun({
        admin,
        requestedByMemberId: "mem-1",
        runId: run.id,
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).resolves.toEqual({ canceled: false, run });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("retryWallieRun queued run configuration (WAL-3 regression)", () => {
  function pinnedRetry(humanCredentialStatus?: string) {
    const digest = "a".repeat(64);
    mocks.loadPinnedFactoryExecution.mockResolvedValue({
      agent: { provider: "codex", model: "gpt-5.5" },
      canonicalDigest: digest,
      repositoryId: "repo-default",
      sandboxProvider: "e2b",
    });
    mocks.loadPinnedFactoryRepositoryId.mockResolvedValue("repo-pinned");
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, rpc, supabase } = buildSupabaseMocks({
      agentConfig: [{ key: "agent_provider", value_json: "live-provider-unavailable" }],
      enqueueCalls,
      humanCredentialStatus,
      primaryRepositoryId: "repo-live",
      repositories: [{ full_name: "acme/pinned", id: "repo-pinned" }],
    });
    return {
      enqueueCalls,
      rpc,
      digest,
      retry: () =>
        retryWallieRun({
          admin,
          runId: "run-1",
          requestedByMemberId: "mem-1",
          supabase,
          workspace: { id: "ws-1", name: "Acme", slug: "acme" },
        }),
    };
  }

  it("preflights and queues the admitted model and sandbox after live settings change", async () => {
    const { enqueueCalls, retry, digest } = pinnedRetry();
    mocks.loadWorkspaceSandboxOverview.mockResolvedValueOnce({
      activeProvider: "vercel",
      connections: {
        e2b: { connectionRevision: "revision-e2b", status: "connected" },
        vercel: null,
      },
      enabledProviders: ["e2b", "vercel"],
    });
    await retry();
    expect(mocks.assertCurrentSandboxCapabilityCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: { provider: "codex", model: "gpt-5.5" },
        connection: { provider: "e2b", revision: "revision-e2b" },
        definitionDigest: digest,
        repositoryId: "repo-pinned",
      }),
    );
    expect(enqueueCalls).toEqual([
      expect.objectContaining({
        p_agent_model_provider: "codex",
        p_agent_model_name: "gpt-5.5",
        p_retry_run_id: "run-1",
        p_run_type: "code",
      }),
    ]);
  });

  it("blocks a pinned Retry if its sandbox revokes access even when the live sandbox is connected", async () => {
    const { enqueueCalls, retry } = pinnedRetry();
    await expect(retry()).rejects.toMatchObject({
      code: "sandbox_connection_missing",
      provider: "e2b",
    });
    expect(enqueueCalls).toEqual([]);
  });

  it("checks the original pinned session owner before admitting a retry", async () => {
    const { enqueueCalls, retry, rpc } = pinnedRetry("expired");
    await expect(retry()).rejects.toMatchObject({
      code: "factory_credential_unavailable",
      statusCode: 422,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("check_session_agent_credential", {
      p_workspace_id: "ws-1",
      p_creator_member_id: "original-owner",
      p_agent_provider: "codex",
      p_agent_model: "gpt-5.5",
    });
    expect(enqueueCalls).toEqual([]);
  });

  it("keeps pinned Retry on the checkpoint-aware RPC if its schema is unavailable", async () => {
    const { retry, rpc } = pinnedRetry();
    mocks.resolveSandboxImplementation.mockReturnValue("fake");
    rpc.mockResolvedValueOnce({ data: "ready", error: null }).mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        details: "",
        hint: "",
        message: "Missing RPC",
        name: "PostgrestError",
      },
    });
    await expect(retry()).rejects.toMatchObject({ code: "PGRST202" });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("enqueue_session_retry_with_checkpoint", expect.anything());
  });

  it("stamps the queued run with the workspace's configured model and provider", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [
        { key: "agent_model", value_json: "claude-sonnet-4-20250514" },
        { key: "agent_provider", value_json: "claude_code" },
      ],
      enqueueCalls,
    });

    const result = await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    expect(result.created).toBe(true);
    expect(enqueueCalls).toHaveLength(1);
    const inserted = enqueueCalls[0]!;
    expect(inserted.p_agent_model_name).toBe("claude-sonnet-4-20250514");
    expect(inserted.p_agent_model_name).not.toBe("wallie-control-plane-stub");
    // Underscore aliases that the settings UI persists must be normalized to
    // the canonical dashed form runners expect.
    expect(inserted.p_agent_model_provider).toBe("claude-code");
    expect(inserted.p_expected_stage_id).toBe("stage-product");
    expect(inserted.p_retry_run_id).toBe("run-1");
  });

  it("refuses to enqueue a run for an archived session", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      archivedAt: "2026-06-07T12:00:00.000Z",
      enqueueCalls,
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({ code: "session_archived" });

    expect(enqueueCalls).toHaveLength(0);
  });

  it("refuses to enqueue a run for a completed (approved) session", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      phaseStatus: "approved",
      enqueueCalls,
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({ code: "session_not_runnable" });

    expect(enqueueCalls).toHaveLength(0);
  });

  it("falls back to the runner default when the workspace has not configured a model", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
    });

    await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    const inserted = enqueueCalls[0]!;
    expect(inserted.p_agent_model_name).not.toBe("wallie-control-plane-stub");
    expect(typeof inserted.p_agent_model_name).toBe("string");
    expect((inserted.p_agent_model_name as string).length).toBeGreaterThan(0);
    expect(typeof inserted.p_agent_model_provider).toBe("string");
    expect((inserted.p_agent_model_provider as string).length).toBeGreaterThan(0);
  });

  it("preserves code mode from the original run when retrying", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      existingRun: buildAgentRunRow({
        finished_at: baseTimestamp,
        run_type: "code",
        status: "error",
      }),
      enqueueCalls,
      primaryRepositoryId: "repo-1",
      repositories: [{ full_name: "acme/app", id: "repo-1" }],
    });

    await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    expect(enqueueCalls[0]!.p_run_type).toBe("code");
  });

  it("returns the affected provider when its capability check is stale", async () => {
    mocks.loadWorkspaceSandboxOverview.mockResolvedValueOnce({
      activeProvider: "e2b",
      connections: {
        daytona: null,
        e2b: {
          apiKeyPreview: "e2b_...1234",
          connectionRevision: "revision-e2b",
          lastValidatedAt: baseTimestamp,
          lastValidationError: null,
          status: "connected",
          updatedAt: baseTimestamp,
          workspaceId: "ws-1",
        },
        vercel: null,
      },
      enabledProviders: ["vercel", "e2b", "daytona"],
      revision: 2,
      updatedAt: baseTimestamp,
    });
    mocks.assertCurrentSandboxCapabilityCheck.mockRejectedValueOnce(
      new SandboxCapabilityCheckStaleError("e2b"),
    );
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
      primaryRepositoryId: "repo-1",
      repositories: [{ full_name: "acme/app", id: "repo-1" }],
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({
      code: "sandbox_capability_check_stale",
      provider: "e2b",
      statusCode: 422,
    });
    expect(enqueueCalls).toHaveLength(0);
  });

  it("blocks code mode when the configured repository id does not resolve", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      existingRun: buildAgentRunRow({
        finished_at: baseTimestamp,
        run_type: "code",
        status: "error",
      }),
      enqueueCalls,
      primaryRepositoryId: "repo-missing",
      repositories: [],
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({
      code: "repository_unavailable",
      statusCode: 422,
    });

    expect(enqueueCalls).toHaveLength(0);
  });

  it("blocks queued runs when the workspace Vercel Sandbox connection is missing", async () => {
    mocks.loadWorkspaceSandboxOverview.mockResolvedValueOnce({
      activeProvider: "vercel",
      connections: { daytona: null, e2b: null, vercel: null },
      enabledProviders: ["vercel", "e2b", "daytona"],
      revision: 1,
      updatedAt: baseTimestamp,
    });
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({
      code: "sandbox_connection_missing",
      statusCode: 422,
    });

    expect(enqueueCalls).toHaveLength(0);
  });

  it("blocks queued runs when the active sandbox provider is disabled", async () => {
    mocks.loadWorkspaceSandboxOverview.mockResolvedValueOnce({
      activeProvider: "e2b",
      connections: {
        daytona: null,
        e2b: {
          apiKeyPreview: "e2b_...1234",
          connectionRevision: "revision-e2b",
          lastValidatedAt: baseTimestamp,
          lastValidationError: null,
          status: "connected",
          updatedAt: baseTimestamp,
          workspaceId: "ws-1",
        },
        vercel: null,
      },
      enabledProviders: ["vercel"],
      revision: 2,
      updatedAt: baseTimestamp,
    });
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
      primaryRepositoryId: "repo-1",
      repositories: [{ full_name: "acme/app", id: "repo-1" }],
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({
      code: "sandbox_connection_invalid",
      provider: "e2b",
      statusCode: 422,
    });
    expect(mocks.assertCurrentSandboxCapabilityCheck).not.toHaveBeenCalled();
    expect(enqueueCalls).toHaveLength(0);
  });

  it("blocks queued runs when Daytona's saved control plane is no longer allowed", async () => {
    mocks.loadWorkspaceSandboxOverview.mockResolvedValueOnce({
      activeProvider: "daytona",
      connections: {
        daytona: {
          apiKeyPreview: "daytona_…1234",
          apiUrl: "https://retired-daytona.example/api",
          connectionRevision: "revision-daytona",
          lastValidatedAt: baseTimestamp,
          lastValidationError: "Daytona API URL is not allowed by this Wallie deployment.",
          status: "error",
          target: null,
          updatedAt: baseTimestamp,
          workspaceId: "ws-1",
        },
        e2b: null,
        vercel: null,
      },
      enabledProviders: ["vercel", "e2b", "daytona"],
      revision: 2,
      updatedAt: baseTimestamp,
    });
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
      primaryRepositoryId: "repo-1",
      repositories: [{ full_name: "acme/app", id: "repo-1" }],
    });

    await expect(
      retryWallieRun({
        admin,
        runId: "run-1",
        requestedByMemberId: "mem-1",
        supabase,
        workspace: { id: "ws-1", name: "Acme", slug: "acme" },
      }),
    ).rejects.toMatchObject({
      code: "sandbox_connection_invalid",
      provider: "daytona",
      statusCode: 422,
    });
    expect(mocks.assertCurrentSandboxCapabilityCheck).not.toHaveBeenCalled();
    expect(enqueueCalls).toHaveLength(0);
  });

  it("allows queued runs without a Vercel connection when fake sandbox execution is selected", async () => {
    mocks.resolveSandboxImplementation.mockReturnValueOnce("fake");
    mocks.loadWorkspaceSandboxOverview.mockResolvedValueOnce({
      activeProvider: "vercel",
      connections: { daytona: null, e2b: null, vercel: null },
      enabledProviders: ["vercel", "e2b", "daytona"],
      revision: 1,
      updatedAt: baseTimestamp,
    });
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
    });

    await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    expect(enqueueCalls).toHaveLength(1);
  });
});

describe("retryWallieRun historical source eligibility", () => {
  describe.each(["in_progress", "awaiting_review", "rejected"] as const)(
    "%s sessions",
    (phaseStatus) => {
      it.each(["error", "canceled", "success"] as const)(
        "queues the current stage from a historical %s run",
        async (status) => {
          const enqueueCalls: Array<Record<string, unknown>> = [];
          const { admin, supabase } = buildSupabaseMocks({
            agentConfig: [],
            enqueueCalls,
            existingRun: buildAgentRunRow({
              finished_at: baseTimestamp,
              stage_id: "historical-stage",
              stage_name: "Historical stage",
              stage_slug: "historical",
              status,
            }),
            phaseStatus,
          });

          const result = await retryWallieRun({
            admin,
            runId: "run-1",
            requestedByMemberId: "mem-1",
            supabase,
            workspace: { id: "ws-1", name: "Acme", slug: "acme" },
          });

          expect(result.created).toBe(true);
          expect(enqueueCalls).toHaveLength(1);
          expect(enqueueCalls[0]).toMatchObject({
            p_expected_stage_id: "stage-product",
            p_retry_run_id: "run-1",
          });
        },
      );
    },
  );

  describe.each([
    { archivedAt: null, phaseStatus: "approved", code: "session_not_runnable" },
    {
      archivedAt: "2026-11-08T12:00:00.000Z",
      phaseStatus: "rejected",
      code: "session_archived",
    },
  ] as const)("blocked session $code", ({ archivedAt, phaseStatus, code }) => {
    it.each(["error", "canceled", "success"] as const)(
      "rejects a historical %s run without enqueueing",
      async (status) => {
        const enqueueCalls: Array<Record<string, unknown>> = [];
        const { admin, supabase } = buildSupabaseMocks({
          agentConfig: [],
          archivedAt,
          enqueueCalls,
          existingRun: buildAgentRunRow({ stage_id: "historical-stage", status }),
          phaseStatus,
        });

        await expect(
          retryWallieRun({
            admin,
            runId: "run-1",
            requestedByMemberId: "mem-1",
            supabase,
            workspace: { id: "ws-1", name: "Acme", slug: "acme" },
          }),
        ).rejects.toMatchObject({ code, statusCode: 409 });
        expect(enqueueCalls).toHaveLength(0);
      },
    );
  });

  it("adopts active work instead of enqueueing another historical retry", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const activeRun = buildAgentRunRow({ agent_job_id: "active-job", id: "active-run" });
    const { admin, supabase } = buildSupabaseMocks({
      activeRunForSession: activeRun,
      agentConfig: [],
      enqueueCalls,
      existingRun: buildAgentRunRow({ stage_id: "historical-stage", status: "error" }),
    });

    const result = await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    expect(result).toEqual({ created: false, jobId: "active-job", run: activeRun });
    expect(enqueueCalls).toHaveLength(0);
  });
});

describe("retryWallieRun legacy runless job compatibility", () => {
  it("acknowledges accepted work without waiting for a capacity-blocked worker", async () => {
    vi.useFakeTimers();
    const lookup = vi.fn(() => null);
    const { admin, supabase } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls: [],
      enqueueReceipt: { created: false, job_id: "job-existing", run_id: null },
      loadRunByJobId: lookup,
    });

    const result = await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    expect(result).toEqual({ created: false, jobId: "job-existing", run: null });
    expect(lookup).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("retryWallieRun checkpoint-aware enqueue", () => {
  it("runs the caller's worker wake once the retry is queued", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const { admin, supabase } = buildSupabaseMocks({ agentConfig: [], enqueueCalls });
    const queuedAtWake: number[] = [];

    await retryWallieRun({
      admin,
      runId: "run-1",
      requestedByMemberId: "mem-1",
      supabase,
      wake: async () => void queuedAtWake.push(enqueueCalls.length),
      workspace: { id: "ws-1", name: "Acme", slug: "acme" },
    });

    expect(queuedAtWake).toEqual([1]);
  });

  it.each([
    {
      failure: "a missing RPC in the schema cache",
      code: "PGRST202",
      message: "Could not find the function in the schema cache",
    },
    { failure: "a stage change", code: "55000", message: "Session stage changed." },
    { failure: "a lost response", code: "", message: "TypeError: fetch failed" },
  ])(
    "propagates $failure for an unpinned Retry without falling back",
    async ({ code, message }) => {
      const { admin, rpc, supabase } = buildSupabaseMocks({ agentConfig: [], enqueueCalls: [] });
      const error = { code, details: "", hint: "", message, name: "PostgrestError" };
      rpc.mockResolvedValueOnce({ data: null, error });

      await expect(
        retryWallieRun({
          admin,
          runId: "run-1",
          requestedByMemberId: "mem-1",
          supabase,
          workspace: { id: "ws-1", name: "Acme", slug: "acme" },
        }),
      ).rejects.toEqual(error);

      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        "enqueue_session_retry_with_checkpoint",
        expect.objectContaining({
          p_session_id: "sess-1",
          p_workspace_id: "ws-1",
          p_expected_stage_id: "stage-product",
          p_requested_by_member_id: "mem-1",
          p_retry_run_id: "run-1",
        }),
      );
    },
  );
});

describe("enqueueSessionJobWithRun atomic receipt", () => {
  it("uses the committed existing run receipt without legacy polling or direct mutations", async () => {
    const enqueueCalls: Array<Record<string, unknown>> = [];
    const legacyLookup = vi.fn();
    const { admin, rpc } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls,
      enqueueReceipt: { created: false, job_id: "job-legacy", run_id: "run-legacy" },
      receiptRun: buildAgentRunRow({
        agent_job_id: "job-legacy",
        id: "run-legacy",
        status: "running",
      }),
      loadRunByJobId: legacyLookup,
    });
    const result = await enqueueSessionJobWithRun({
      admin: admin!,
      requestedByMemberId: "mem-1",
      runType: "project",
      session: { id: "sess-1", workspace_id: "ws-1", current_stage_id: "stage-product" },
      triggerType: "manual_retry",
    });
    expect(result).toMatchObject({
      created: false,
      jobId: "job-legacy",
      run: { id: "run-legacy", status: "running" },
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "enqueue_session_job_with_run",
      expect.objectContaining({
        p_session_id: "sess-1",
        p_workspace_id: "ws-1",
        p_expected_stage_id: "stage-product",
        p_requested_by_member_id: "mem-1",
        p_trigger_type: "manual_retry",
        p_run_type: "project",
      }),
    );
    expect(legacyLookup).not.toHaveBeenCalled();
  });

  it.each(["success", "error", "canceled", null] as const)(
    "preserves an accepted job when its receipt run becomes %s before it is fetched",
    async (status) => {
      const { admin } = buildSupabaseMocks({
        agentConfig: [],
        enqueueCalls: [],
        enqueueReceipt: { created: false, job_id: "job-legacy", run_id: "run-legacy" },
        receiptRun: status
          ? buildAgentRunRow({ agent_job_id: "job-legacy", id: "run-legacy", status })
          : null,
      });
      const result = await enqueueSessionJobWithRun({
        admin: admin!,
        requestedByMemberId: "mem-1",
        runType: "project",
        session: { id: "sess-1", workspace_id: "ws-1", current_stage_id: "stage-product" },
        triggerType: "manual_retry",
      });
      expect(result).toEqual({ created: false, jobId: "job-legacy", run: null });
    },
  );

  it("maps an exhausted admission receipt to a typed 409 conflict", async () => {
    const { admin } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls: [],
      enqueueReceipt: { created: false, job_id: null, run_id: null },
    });

    await expect(
      enqueueSessionJobWithRun({
        admin: admin!,
        requestedByMemberId: "mem-1",
        runType: "project",
        session: { id: "sess-1", workspace_id: "ws-1", current_stage_id: "stage-product" },
        triggerType: "manual_retry",
      }),
    ).rejects.toMatchObject({
      name: "WallieActionError",
      code: "execution_budget_exhausted",
      statusCode: 409,
    });
  });

  it("propagates an atomic enqueue failure without compensating deletes or polling", async () => {
    const failure = {
      code: "55000",
      details: "",
      hint: "",
      message: "Session stage changed.",
      name: "PostgrestError",
    } satisfies PostgrestError;
    const legacyLookup = vi.fn();
    const { admin, rpc } = buildSupabaseMocks({
      agentConfig: [],
      enqueueCalls: [],
      enqueueError: failure,
      loadRunByJobId: legacyLookup,
    });
    await expect(
      enqueueSessionJobWithRun({
        admin: admin!,
        requestedByMemberId: "mem-1",
        runType: "project",
        session: { id: "sess-1", workspace_id: "ws-1", current_stage_id: "stage-product" },
        triggerType: "manual_retry",
      }),
    ).rejects.toEqual(failure);
    expect(rpc).toHaveBeenCalledOnce();
    expect(legacyLookup).not.toHaveBeenCalled();
  });
});
