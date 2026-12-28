import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";
import { WallieActionError } from "@/lib/wallie/service";

const mocked = vi.hoisted(() => ({
  assertSessionFactoryCredentialReady: vi.fn(),
  assertSessionFirstRunReady: vi.fn(),
  assertSessionSandboxCapabilityReady: vi.fn(),
  createSessionWithFirstJob: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  decryptSecretValue: vi.fn(),
  fetchLinearIssue: vi.fn(),
  findSessionCreationRequest: vi.fn(),
  generateSessionTitle: vi.fn(),
  loadActiveFactoryExecution: vi.fn(),
  loadBrowserSessionFactories: vi.fn(),
  loadSessionFirstRunPrerequisites: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/linear/client", () => ({
  fetchLinearIssue: mocked.fetchLinearIssue,
}));

vi.mock("@/lib/sessions/generate-title", () => ({
  generateSessionTitle: mocked.generateSessionTitle,
}));

vi.mock("@/lib/secrets/crypto", () => ({
  decryptSecretValue: mocked.decryptSecretValue,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadActiveFactoryExecution: mocked.loadActiveFactoryExecution,
}));

vi.mock("@/lib/sessions/browser-factory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sessions/browser-factory")>()),
  loadBrowserSessionFactories: mocked.loadBrowserSessionFactories,
}));

vi.mock("@/lib/wallie/service", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/wallie/service")>("@/lib/wallie/service");
  return {
    WallieActionError: actual.WallieActionError,
    assertSessionFactoryCredentialReady: mocked.assertSessionFactoryCredentialReady,
    assertSessionFirstRunReady: mocked.assertSessionFirstRunReady,
    assertSessionSandboxCapabilityReady: mocked.assertSessionSandboxCapabilityReady,
    createSessionWithFirstJob: mocked.createSessionWithFirstJob,
    findSessionCreationRequest: mocked.findSessionCreationRequest,
    loadSessionFirstRunPrerequisites: mocked.loadSessionFirstRunPrerequisites,
  };
});

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { POST } from "./route";

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const REPOSITORY_ID = "44444444-4444-4444-8444-444444444444";
const ARCHIVED_REPOSITORY_ID = "55555555-5555-4555-8555-555555555555";
const ALTERNATE_REPOSITORY_ID = "defafafa-defa-4faf-8afa-defafafafafa";
const READ_CONTEXT_REPOSITORY_ID = "66666666-6666-4666-8666-666666666666";
const FACTORY_ID = "77777777-7777-4777-8777-777777777777";
const STAGE_ID = "88888888-8888-4888-8888-888888888888";
const ATTACHMENT_ID = "99999999-9999-4999-8999-999999999999";

type RepositoryRow = {
  default_branch: string | null;
  default_programming_language: string | null;
  full_name: string;
  html_url: string;
  id: string;
  is_archived: boolean;
  private: boolean;
};

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/sessions", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

function makeRepository(id: string, isArchived = false): RepositoryRow {
  return {
    default_branch: "main",
    default_programming_language: "TypeScript",
    full_name: `acme/${id.slice(0, 8)}`,
    html_url: `https://github.com/acme/${id.slice(0, 8)}`,
    id,
    is_archived: isArchived,
    private: false,
  };
}

function buildSupabaseMock(
  onboardingRow: {
    selected_github_repository_id: string | null;
    status: string;
  } | null = { selected_github_repository_id: null, status: "completed" },
  sourceSession?: { execute_pinned_definition: boolean },
) {
  return {
    from(table: string) {
      if (table === "sessions") {
        const sourceQuery = {
          eq: () => sourceQuery,
          maybeSingle: async () => ({ data: sourceSession ?? null, error: null }),
          select: () => sourceQuery,
        };
        return sourceQuery;
      }
      if (table !== "workspace_onboarding") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: onboardingRow, error: null }) }),
        }),
      };
    },
  };
}

function buildAdminMock(
  opts: {
    admittedRepositoryId?: string;
    firstRepository?: RepositoryRow | null;
    linearSecret?: string | null;
    linkedSessions?: { id: string; linear_issue_id: string; workspace_id: string }[];
    primaryRepositoryId?: string | null;
    repositoriesById?: Record<string, RepositoryRow>;
  } = {},
) {
  const repositoriesById = opts.repositoriesById ?? {};
  const firstRepository = opts.firstRepository ?? null;
  const linearSecret = opts.linearSecret === undefined ? "encrypted-linear-key" : opts.linearSecret;

  return {
    from(table: string) {
      if (table === "sessions") {
        let rows = opts.linkedSessions ?? [];
        const query = {
          eq(column: "workspace_id", value: string) {
            rows = rows.filter((row) => row[column] === value);
            return query;
          },
          in: async (column: "linear_issue_id", values: string[]) => ({
            data: rows.filter((row) => values.includes(row[column])),
            error: null,
          }),
          select: () => query,
        };
        return query;
      }
      if (table === "session_factory_admission_inputs") {
        const query = {
          eq: () => query,
          maybeSingle: async () => ({
            data: opts.admittedRepositoryId
              ? { github_repository_id: opts.admittedRepositoryId }
              : null,
            error: null,
          }),
          select: () => query,
        };
        return query;
      }
      if (table === "workspace_secrets") {
        let matchesWorkspace = false;
        let matchesKey = false;
        const builder = {
          eq(column: string, value: string) {
            if (column === "workspace_id") matchesWorkspace = value === WORKSPACE_ID;
            if (column === "key") matchesKey = value === "LINEAR_API_KEY";
            return builder;
          },
          maybeSingle: async () => ({
            data:
              matchesWorkspace && matchesKey && linearSecret
                ? { encrypted_value: linearSecret }
                : null,
            error: null,
          }),
          select: () => builder,
        };
        return builder;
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

      if (table === "github_repositories") {
        let selectedId: string | null = null;
        let scopedToWorkspace = false;
        let scopedToActive = false;
        let limited = false;

        const builder = {
          eq(column: string, value: string | boolean) {
            if (column === "id" && typeof value === "string") {
              selectedId = value;
            }
            if (column === "workspace_id") {
              scopedToWorkspace = value === WORKSPACE_ID;
            }
            if (column === "is_archived") {
              scopedToActive = value === false;
            }
            return builder;
          },
          limit(count: number) {
            limited = count === 1;
            return builder;
          },
          maybeSingle: async () => {
            if (!scopedToWorkspace) {
              return { data: null, error: null };
            }

            if (selectedId) {
              const repository = repositoriesById[selectedId] ?? null;
              if (!repository) {
                return { data: null, error: null };
              }
              if (scopedToActive && repository.is_archived) {
                return { data: null, error: null };
              }
              return { data: repository, error: null };
            }

            if (limited && scopedToActive && firstRepository && !firstRepository.is_archived) {
              return { data: firstRepository, error: null };
            }

            return { data: null, error: null };
          },
          order: () => builder,
          select: () => builder,
        };
        return builder;
      }

      throw new Error(`unexpected admin table ${table}`);
    },
  };
}

function setupAccess(...args: Parameters<typeof buildSupabaseMock>) {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: MEMBER_ID, is_active: true, kind: "human", role: "owner" },
      supabase: buildSupabaseMock(...args),
      user: { id: "user-1" },
      workspace: { id: WORKSPACE_ID, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
}

function setupAccessAs(caller: { memberId: string; userId: string; workspaceId?: string }) {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: caller.memberId, is_active: true, kind: "human", role: "member" },
      supabase: buildSupabaseMock(),
      user: { id: caller.userId },
      workspace: { id: caller.workspaceId ?? WORKSPACE_ID, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
}

async function createUpToTheLimit() {
  for (let count = 0; count < RATE_LIMITS.sessionCreate.max; count += 1) {
    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));
    expect(response.status).toBe(201);
  }
}

describe("POST /api/sessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRateLimitsForTesting();
    mocked.assertSessionFactoryCredentialReady.mockReset().mockResolvedValue(undefined);
    mocked.generateSessionTitle.mockResolvedValue(null);
    mocked.findSessionCreationRequest.mockResolvedValue(null);
    mocked.loadActiveFactoryExecution.mockResolvedValue(null);
    mocked.loadBrowserSessionFactories
      .mockReset()
      .mockResolvedValue([
        { id: FACTORY_ID, isDefault: true, name: "Default factory", status: "active" },
      ]);
    setupAccess();
    mocked.createSupabaseAdminClient.mockReturnValue(
      buildAdminMock({
        firstRepository: makeRepository(REPOSITORY_ID),
        repositoriesById: { [REPOSITORY_ID]: makeRepository(REPOSITORY_ID) },
      }),
    );
    mocked.loadSessionFirstRunPrerequisites.mockResolvedValue({
      agentConfig: { model: "gpt-5.5", provider: "codex" },
      vercelSandboxConnection: {
        connected: true,
        lastValidationError: null,
        projectId: "prj_123",
        projectName: "wallie-sandboxes",
        status: "connected",
        teamId: "team_123",
      },
    });
    mocked.assertSessionFirstRunReady.mockImplementation(({ agentConfig }) => agentConfig);
    mocked.assertSessionSandboxCapabilityReady.mockResolvedValue(undefined);
    mocked.createSessionWithFirstJob.mockResolvedValue({
      jobId: "job-1",
      number: 7,
      runId: "run-1",
      sessionId: "session-1",
      workspaceSlug: "acme",
    });
    mocked.decryptSecretValue.mockReturnValue("linear-api-key");
    mocked.fetchLinearIssue.mockResolvedValue({
      description: "Issue description",
      id: "linear-issue-id",
      identifier: "TEAM-42",
      previousIdentifiers: [],
      stateName: "Todo",
      title: "Linear issue title",
      url: "https://linear.app/acme/issue/TEAM-42/canonical-title",
    });
  });

  it("creates sessions up to the member's limit, then answers 429 without creating", async () => {
    const { max } = RATE_LIMITS.sessionCreate;
    await createUpToTheLimit();
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(max);
    vi.clearAllMocks();

    const blocked = await POST(
      makeRequest({
        linearIssueUrl: "https://linear.app/team/issue/TEAM-42/some-slug",
        promptMd: "Add SSO",
        requestId: ATTACHMENT_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("X-RateLimit-Limit")).toBe(String(max));
    expect(blocked.headers.get("X-RateLimit-Remaining")).toBe("0");
    const retryAfter = Number(blocked.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(RATE_LIMITS.sessionCreate.windowMs / 1000);
    await expect(blocked.json()).resolves.toEqual({
      error: "Rate limit exceeded. Please retry later.",
      retryAfterSeconds: retryAfter,
    });
    expect(mocked.findSessionCreationRequest).not.toHaveBeenCalled();
    expect(mocked.loadSessionFirstRunPrerequisites).not.toHaveBeenCalled();
    expect(mocked.fetchLinearIssue).not.toHaveBeenCalled();
    expect(mocked.generateSessionTitle).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("frees the member's budget once the window has passed", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await createUpToTheLimit();
      const request = { promptMd: "Add SSO", workspaceId: WORKSPACE_ID };
      expect((await POST(makeRequest(request))).status).toBe(429);

      vi.advanceTimersByTime(RATE_LIMITS.sessionCreate.windowMs + 1);
      expect((await POST(makeRequest(request))).status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { name: "another member of the workspace", caller: { memberId: STAGE_ID, userId: "user-2" } },
    {
      name: "the same user in another workspace",
      caller: { memberId: STAGE_ID, userId: "user-1", workspaceId: FACTORY_ID },
    },
  ])("keeps a separate budget for $name", async ({ caller }) => {
    await createUpToTheLimit();
    mocked.createSessionWithFirstJob.mockClear();

    setupAccessAs(caller);
    const other = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));
    expect(other.status).toBe(201);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(1);

    setupAccess();
    const original = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));
    expect(original.status).toBe(429);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(1);
  });

  it("does not spend the budget on invalid or unauthorized requests", async () => {
    const { max } = RATE_LIMITS.sessionCreate;
    for (let count = 0; count < max; count += 1) {
      const invalid = await POST(makeRequest({ promptMd: " ", workspaceId: WORKSPACE_ID }));
      expect(invalid.status).toBe(400);
    }
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Forbidden",
    });
    for (let count = 0; count < max; count += 1) {
      const denied = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));
      expect(denied.status).toBe(403);
    }

    setupAccess();
    await createUpToTheLimit();
  });

  it("replays a committed request before setup checks or external calls", async () => {
    setupAccess({ status: "in_progress", selected_github_repository_id: null });
    mocked.findSessionCreationRequest.mockResolvedValue({
      jobId: "original-job",
      number: 42,
      runId: "original-run",
      sessionId: "original-session",
      workspaceSlug: "acme",
    });
    const response = await POST(
      makeRequest({
        requestId: ATTACHMENT_ID,
        promptMd: "Add SSO",
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
      processScheduled: true,
    });
    expect(mocked.findSessionCreationRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        commandFactoryId: null,
        creatorMemberId: MEMBER_ID,
        workspaceId: WORKSPACE_ID,
        creationRequest: {
          id: ATTACHMENT_ID,
          fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      }),
    );
    expect(mocked.loadSessionFirstRunPrerequisites).not.toHaveBeenCalled();
    expect(mocked.generateSessionTitle).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("confirms the requested non-default factory definition and repository with the original request id", async () => {
    const pinned = {
      factoryId: FACTORY_ID,
      canonicalDigest: "a".repeat(64),
      pipelineId: "bench-pipeline",
      repositoryId: REPOSITORY_ID,
    };
    mocked.loadBrowserSessionFactories.mockResolvedValueOnce([
      { id: FACTORY_ID, isDefault: false, name: "Bench factory", status: "active" },
    ]);
    mocked.loadActiveFactoryExecution.mockResolvedValueOnce(pinned);
    const response = await POST(
      makeRequest({
        factoryId: FACTORY_ID,
        factoryDefinitionDigest: pinned.canonicalDigest,
        promptMd: "Run the benchmark",
        requestId: ATTACHMENT_ID,
        selectedStageIds: [STAGE_ID],
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocked.loadActiveFactoryExecution).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ from: expect.any(Function) }),
      WORKSPACE_ID,
      FACTORY_ID,
    );
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        commandFactoryId: FACTORY_ID,
        creationRequest: { id: ATTACHMENT_ID, fingerprint: expect.any(String) },
        factoryDefinitionDigest: pinned.canonicalDigest,
        githubRepositoryId: REPOSITORY_ID,
        selectedStageIds: [STAGE_ID],
      }),
    );
  });

  it.each([
    { factory: null, status: 404 },
    { factory: "archived", status: 409 },
    { factory: "active", status: 422 },
  ])("does not create work for a $factory non-default target", async ({ factory, status }) => {
    mocked.loadBrowserSessionFactories.mockResolvedValueOnce(
      factory ? [{ id: FACTORY_ID, isDefault: false, name: "Bench factory", status: factory }] : [],
    );
    const response = await POST(
      makeRequest({
        factoryId: FACTORY_ID,
        promptMd: "Do not create this session",
        requestId: ATTACHMENT_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(response.status).toBe(status);
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
    expect(mocked.loadSessionFirstRunPrerequisites).not.toHaveBeenCalled();
  });

  it("does not fetch a workspace Linear issue into an explicit non-default factory", async () => {
    mocked.loadBrowserSessionFactories.mockResolvedValueOnce([
      { id: FACTORY_ID, isDefault: false, name: "Bench factory", status: "active" },
    ]);
    mocked.loadActiveFactoryExecution.mockResolvedValueOnce({ factoryId: FACTORY_ID });
    const response = await POST(
      makeRequest({
        factoryId: FACTORY_ID,
        linearIssueUrl: "https://linear.app/acme/issue/TEAM-42",
        requestId: ATTACHMENT_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(response.status).toBe(400);
    expect(mocked.fetchLinearIssue).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("recovers a browser retry of an API-first creation after the active revision changes", async () => {
    const pinned = {
      repositoryId: REPOSITORY_ID,
      canonicalDigest: "a".repeat(64),
      factoryId: FACTORY_ID,
    };
    const original = {
      jobId: "api-job",
      number: 42,
      runId: "api-run",
      sessionId: "api-session",
      workspaceSlug: "acme",
    };
    const body = {
      factoryDefinitionDigest: pinned.canonicalDigest,
      githubRepositoryId: REPOSITORY_ID,
      promptMd: "Use the approved execution grant.",
      requestId: ATTACHMENT_ID,
      title: "Original request",
      workspaceId: WORKSPACE_ID,
    };
    mocked.loadActiveFactoryExecution.mockResolvedValue(pinned);
    mocked.findSessionCreationRequest.mockResolvedValueOnce(null).mockResolvedValueOnce(original);
    mocked.createSessionWithFirstJob.mockResolvedValueOnce(original);

    const lost = await POST(makeRequest(body));
    expect(lost.status).toBe(201);
    mocked.loadActiveFactoryExecution.mockResolvedValue({
      ...pinned,
      canonicalDigest: "b".repeat(64),
    });
    const retry = await POST(makeRequest(body));

    expect(retry.status).toBe(201);
    await expect(retry.json()).resolves.toMatchObject({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
      processScheduled: true,
    });
    expect(mocked.findSessionCreationRequest.mock.calls[1][0].creationRequest).toEqual(
      mocked.createSessionWithFirstJob.mock.calls[0][0].creationRequest,
    );
    expect(mocked.loadActiveFactoryExecution).toHaveBeenCalledTimes(1);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(1);
  });

  it("preflights a deliberate restart against the current factory revision", async () => {
    const pinned = {
      repositoryId: REPOSITORY_ID,
      canonicalDigest: "a".repeat(64),
      factoryId: FACTORY_ID,
    };
    mocked.loadActiveFactoryExecution.mockResolvedValue(pinned);
    setupAccess(undefined, {
      execute_pinned_definition: true,
    });

    const response = await POST(
      makeRequest({
        factoryDefinitionDigest: pinned.canonicalDigest,
        githubRepositoryId: REPOSITORY_ID,
        promptMd: "Start fresh",
        requestId: ATTACHMENT_ID,
        restartOfSessionId: STAGE_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocked.findSessionCreationRequest).toHaveBeenCalledWith(
      expect.objectContaining({ restartOfSessionId: STAGE_ID }),
    );
    expect(mocked.loadSessionFirstRunPrerequisites).toHaveBeenCalledWith(
      expect.objectContaining({ pinned, workspaceId: WORKSPACE_ID }),
    );
    expect(mocked.assertSessionSandboxCapabilityReady).toHaveBeenCalledWith(
      expect.objectContaining({
        definitionDigest: pinned.canonicalDigest,
        repository: expect.objectContaining({ id: REPOSITORY_ID }),
      }),
    );
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        factoryDefinitionDigest: pinned.canonicalDigest,
        githubRepositoryId: REPOSITORY_ID,
        restartOfSessionId: STAGE_ID,
      }),
    );
  });

  it("confirms the checked factory digest for a pinned request without a client request ID", async () => {
    const pinned = {
      repositoryId: REPOSITORY_ID,
      canonicalDigest: "a".repeat(64),
      factoryId: FACTORY_ID,
    };
    mocked.loadActiveFactoryExecution.mockResolvedValue(pinned);
    const response = await POST(
      makeRequest({ promptMd: "Run the pinned profile", workspaceId: WORKSPACE_ID }),
    );
    expect(response.status).toBe(201);
    expect(mocked.assertSessionFactoryCredentialReady).toHaveBeenCalledWith(
      expect.objectContaining({
        definition: pinned,
        creatorMemberId: MEMBER_ID,
        factoryId: FACTORY_ID,
      }),
    );
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        commandFactoryId: null,
        factoryDefinitionDigest: pinned.canonicalDigest,
        creationRequest: {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          fingerprint: expect.any(String),
        },
      }),
    );
    expect(mocked.findSessionCreationRequest).not.toHaveBeenCalled();
  });

  it("blocks creation when a pinned execution profile is unavailable", async () => {
    mocked.loadActiveFactoryExecution.mockResolvedValue({
      repositoryId: REPOSITORY_ID,
      canonicalDigest: "a".repeat(64),
      factoryId: FACTORY_ID,
    });
    mocked.assertSessionFactoryCredentialReady.mockRejectedValueOnce(
      new WallieActionError({
        code: "factory_profile_unavailable",
        message: "Choose a supported agent for the approved MCP tools.",
        statusCode: 422,
      }),
    );
    const response = await POST(
      makeRequest({ promptMd: "Run the pinned profile", workspaceId: WORKSPACE_ID }),
    );
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ code: "factory_profile_unavailable" });
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("requires access to the source session even with an explicit restart repository", async () => {
    mocked.loadActiveFactoryExecution.mockResolvedValue({
      canonicalDigest: "a".repeat(64),
      factoryId: FACTORY_ID,
      repositoryId: REPOSITORY_ID,
    });

    const response = await POST(
      makeRequest({
        githubRepositoryId: REPOSITORY_ID,
        promptMd: "Start fresh",
        requestId: ATTACHMENT_ID,
        restartOfSessionId: STAGE_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(404);
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it.each([
    { selected: undefined, expected: REPOSITORY_ID },
    { selected: ALTERNATE_REPOSITORY_ID.toUpperCase(), expected: ALTERNATE_REPOSITORY_ID },
  ])(
    "preflights and pins exactly the writable repository $expected",
    async ({ selected, expected }) => {
      const canonicalDigest = "a".repeat(64);
      mocked.loadActiveFactoryExecution.mockResolvedValue({
        canonicalDigest,
        factoryId: FACTORY_ID,
        repositoryId: REPOSITORY_ID,
        writableRepositoryIds: [ALTERNATE_REPOSITORY_ID],
        readContextRepositoryIds: [READ_CONTEXT_REPOSITORY_ID],
      });
      mocked.createSupabaseAdminClient.mockReturnValue(
        buildAdminMock({
          repositoriesById: {
            [REPOSITORY_ID]: makeRepository(REPOSITORY_ID),
            [ALTERNATE_REPOSITORY_ID]: makeRepository(ALTERNATE_REPOSITORY_ID),
          },
        }),
      );

      const response = await POST(
        makeRequest({
          githubRepositoryId: selected,
          promptMd: "Build a factory task",
          requestId: ATTACHMENT_ID,
          workspaceId: WORKSPACE_ID,
        }),
      );

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({ canonicalUrl: "/w/acme/sessions/7" });
      expect(mocked.assertSessionSandboxCapabilityReady).toHaveBeenCalledWith(
        expect.objectContaining({
          definitionDigest: canonicalDigest,
          repository: expect.objectContaining({ id: expected }),
        }),
      );
      expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
        expect.objectContaining({
          factoryDefinitionDigest: canonicalDigest,
          githubRepositoryId: expected,
        }),
      );
    },
  );

  it("keeps the prior pinned repository when restarting without a new selection", async () => {
    mocked.loadActiveFactoryExecution.mockResolvedValue({
      canonicalDigest: "a".repeat(64),
      factoryId: FACTORY_ID,
      repositoryId: REPOSITORY_ID,
      writableRepositoryIds: [ALTERNATE_REPOSITORY_ID],
    });
    setupAccess(undefined, { execute_pinned_definition: true });
    mocked.createSupabaseAdminClient.mockReturnValue(
      buildAdminMock({
        admittedRepositoryId: ALTERNATE_REPOSITORY_ID,
        repositoriesById: { [ALTERNATE_REPOSITORY_ID]: makeRepository(ALTERNATE_REPOSITORY_ID) },
      }),
    );

    const response = await POST(
      makeRequest({
        promptMd: "Restart a factory task",
        requestId: ATTACHMENT_ID,
        restartOfSessionId: STAGE_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        githubRepositoryId: ALTERNATE_REPOSITORY_ID,
        restartOfSessionId: STAGE_ID,
      }),
    );
  });

  it.each([READ_CONTEXT_REPOSITORY_ID, STAGE_ID, ARCHIVED_REPOSITORY_ID])(
    "rejects unavailable writable selection %s before provisioning",
    async (repositoryId) => {
      mocked.loadActiveFactoryExecution.mockResolvedValue({
        canonicalDigest: "a".repeat(64),
        factoryId: FACTORY_ID,
        repositoryId: REPOSITORY_ID,
        readContextRepositoryIds: [READ_CONTEXT_REPOSITORY_ID],
        writableRepositoryIds: [ARCHIVED_REPOSITORY_ID],
      });
      mocked.createSupabaseAdminClient.mockReturnValue(
        buildAdminMock({
          repositoriesById: {
            [ARCHIVED_REPOSITORY_ID]: makeRepository(ARCHIVED_REPOSITORY_ID, true),
          },
        }),
      );

      const response = await POST(
        makeRequest({
          githubRepositoryId: repositoryId,
          promptMd: "Build a factory task",
          workspaceId: WORKSPACE_ID,
        }),
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ code: "session_options_changed" });
      expect(mocked.assertSessionSandboxCapabilityReady).not.toHaveBeenCalled();
      expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
    },
  );

  it("refreshes the create dialog when the confirmed factory changed", async () => {
    mocked.loadActiveFactoryExecution.mockResolvedValue({
      repositoryId: REPOSITORY_ID,
      canonicalDigest: "b".repeat(64),
    });
    const response = await POST(
      makeRequest({
        factoryDefinitionDigest: "a".repeat(64),
        requestId: ATTACHMENT_ID,
        promptMd: "Add SSO",
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "session_options_changed" });
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("refreshes session options when the first definition was activated after preflight", async () => {
    mocked.createSessionWithFirstJob.mockRejectedValueOnce({
      code: "P0003",
      message: "Selected pipeline stages changed or do not belong to this pipeline",
    });
    const response = await POST(makeRequest({ promptMd: "Run a task", workspaceId: WORKSPACE_ID }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      code: "session_options_changed",
      error: "Session options changed. Refresh the repository and stages, then try again.",
    });
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        factoryDefinitionDigest: null,
        creationRequest: { id: expect.any(String), fingerprint: expect.any(String) },
      }),
    );
  });

  it("checks workspace access before looking up a creation request", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Forbidden",
    });
    const response = await POST(
      makeRequest({ requestId: ATTACHMENT_ID, promptMd: "Add SSO", workspaceId: WORKSPACE_ID }),
    );
    expect(response.status).toBe(403);
    expect(mocked.generateSessionTitle).not.toHaveBeenCalled();
    expect(mocked.findSessionCreationRequest).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it.each(["lookup", "creation"])(
    "rejects changed input for an existing request during %s",
    async (source) => {
      const failure = { code: "P0005", message: "Request input changed" };
      if (source === "lookup") mocked.findSessionCreationRequest.mockRejectedValueOnce(failure);
      else mocked.createSessionWithFirstJob.mockRejectedValueOnce(failure);
      const response = await POST(
        makeRequest({ requestId: ATTACHMENT_ID, promptMd: "Add SSO", workspaceId: WORKSPACE_ID }),
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "session_request_conflict" });
    },
  );

  it("denies replay when the actor no longer has factory access", async () => {
    mocked.findSessionCreationRequest.mockRejectedValueOnce({
      code: "42501",
      message: "Internal authorization details.",
    });

    const response = await POST(
      makeRequest({ requestId: ATTACHMENT_ID, promptMd: "Add SSO", workspaceId: WORKSPACE_ID }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      code: "factory_access_denied",
      error: "You cannot start a session with the selected factory resources.",
    });
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("does not create when the replay lookup is unavailable", async () => {
    mocked.findSessionCreationRequest.mockRejectedValueOnce(new Error("Database unavailable"));
    const response = await POST(
      makeRequest({ requestId: ATTACHMENT_ID, promptMd: "Add SSO", workspaceId: WORKSPACE_ID }),
    );
    expect(response.status).toBe(500);
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("rejects malformed creation request ids before accessing the workspace", async () => {
    const response = await POST(
      makeRequest({ requestId: "invalid", promptMd: "Add SSO", workspaceId: WORKSPACE_ID }),
    );
    expect(response.status).toBe(400);
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("creates the session and first job through one transactional service mutation", async () => {
    const response = await POST(
      makeRequest({
        attachmentIds: [ATTACHMENT_ID],
        linearIssueUrl: "https://linear.app/team/issue/TEAM-42/some-slug",
        promptMd: "Add SSO",
        selectedStageIds: [STAGE_ID],
        title: "Custom session title",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      canonicalUrl: "/w/acme/sessions/7",
      number: 7,
      processScheduled: true,
    });
    expect(mocked.assertSessionFirstRunReady).toHaveBeenCalledWith(
      expect.objectContaining({
        repository: expect.objectContaining({ id: REPOSITORY_ID, isArchived: false }),
      }),
    );
    expect(mocked.assertSessionSandboxCapabilityReady).toHaveBeenCalledWith(
      expect.objectContaining({
        agentConfig: { model: "gpt-5.5", provider: "codex" },
        repository: expect.objectContaining({ id: REPOSITORY_ID }),
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(1);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentIds: [ATTACHMENT_ID],
        creatorMemberId: MEMBER_ID,
        githubRepositoryId: REPOSITORY_ID,
        linearIssueId: "TEAM-42",
        modelName: "gpt-5.5",
        modelProvider: "codex",
        promptMd: "Add SSO",
        selectedStageIds: [STAGE_ID],
        title: "Linear issue title",
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(mocked.fetchLinearIssue).toHaveBeenCalledWith("linear-api-key", "TEAM-42");
    expect(mocked.generateSessionTitle).not.toHaveBeenCalled();
  });

  it("saves a title generated while the readiness checks run", async () => {
    const promptMd =
      "On the onboarding setup, clarify the left sidebar main headers.\nMore details.";
    const title = Promise.withResolvers<string | null>();
    mocked.generateSessionTitle.mockReturnValue(title.promise);
    const pending = POST(
      makeRequest({
        promptMd,
        attachmentIds: [ATTACHMENT_ID],
        title: "  ",
        workspaceId: WORKSPACE_ID,
      }),
    );
    await vi.waitFor(() =>
      expect(mocked.assertSessionSandboxCapabilityReady).toHaveBeenCalledTimes(1),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
    title.resolve("Clarify onboarding sidebar step headings");
    const response = await pending;

    expect(response.status).toBe(201);
    expect(mocked.generateSessionTitle).toHaveBeenCalledExactlyOnceWith(promptMd);
    const titleStarted = mocked.generateSessionTitle.mock.invocationCallOrder[0]!;
    expect(mocked.loadBrowserSessionFactories.mock.invocationCallOrder[0]).toBeLessThan(
      titleStarted,
    );
    expect(titleStarted).toBeLessThan(
      mocked.loadActiveFactoryExecution.mock.invocationCallOrder[0]!,
    );
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        title: "Clarify onboarding sidebar step headings",
        promptMd,
        attachmentIds: [ATTACHMENT_ID],
      }),
    );
  });

  it("preserves the complete prompt when generation falls back to the first line", async () => {
    const promptMd = `${"A".repeat(100)}\n${"Further detail ".repeat(1_000)}`.trim();
    const response = await POST(makeRequest({ promptMd, workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(201);
    expect(mocked.generateSessionTitle).toHaveBeenCalledExactlyOnceWith(promptMd);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({ title: `${"A".repeat(77)}…`, promptMd }),
    );
  });

  it("preserves explicit titles without calling the model", async () => {
    const response = await POST(
      makeRequest({ promptMd: "Add SSO", title: "  My chosen title  ", workspaceId: WORKSPACE_ID }),
    );

    expect(response.status).toBe(201);
    expect(mocked.generateSessionTitle).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({ title: "My chosen title" }),
    );
  });

  it.each([
    { name: "not accessible", factories: [], status: 404 },
    {
      name: "archived",
      factories: [
        { id: FACTORY_ID, isDefault: true, name: "Default factory", status: "archived" as const },
      ],
      status: 409,
    },
  ])("never sends the prompt for a title when the factory is $name", async (scenario) => {
    mocked.loadBrowserSessionFactories.mockResolvedValue(scenario.factories);
    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));
    expect(response.status).toBe(scenario.status);
    expect(mocked.generateSessionTitle).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("refuses without waiting for the title, and ignores its later failure", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const title = Promise.withResolvers<string | null>();
      mocked.generateSessionTitle.mockReturnValue(title.promise);
      setupAccess({ selected_github_repository_id: null, status: "in_progress" });

      // The title is still pending here, so awaiting it would hang this test.
      const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));
      expect(response.status).toBe(409);
      expect(mocked.generateSessionTitle).toHaveBeenCalledTimes(1);

      title.reject(new Error("title failed"));
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("uses the Linear issue description when no prompt is provided", async () => {
    const response = await POST(
      makeRequest({
        linearIssueUrl: "https://linear.app/team/issue/TEAM-42/some-slug",
        promptMd: "",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({
        linearIssueId: "TEAM-42",
        linearIssueUrl: "https://linear.app/acme/issue/TEAM-42/canonical-title",
        promptMd: "Issue description",
        title: "Linear issue title",
      }),
    );
  });

  it("falls back to the Linear issue title when its description is empty", async () => {
    mocked.fetchLinearIssue.mockResolvedValueOnce({
      description: "   ",
      id: "linear-issue-id",
      identifier: "TEAM-42",
      previousIdentifiers: [],
      stateName: "Todo",
      title: "Linear issue title",
      url: "https://linear.app/acme/issue/TEAM-42/canonical-title",
    });

    await POST(
      makeRequest({
        linearIssueUrl: "https://linear.app/team/issue/TEAM-42/some-slug",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({ promptMd: "Linear issue title" }),
    );
  });

  it("returns a validation error when neither a Linear issue nor prompt is provided", async () => {
    const response = await POST(makeRequest({ promptMd: " ", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Enter a Linear issue URL or a prompt.",
    });
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("rejects an explicit empty stage selection before mutation", async () => {
    const response = await POST(
      makeRequest({ promptMd: "Add SSO", selectedStageIds: [], workspaceId: WORKSPACE_ID }),
    );

    expect(response.status).toBe(400);
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("does not create a session when the Linear issue cannot be loaded", async () => {
    mocked.fetchLinearIssue.mockRejectedValueOnce(new Error("Linear issue not found: TEAM-42"));

    const response = await POST(
      makeRequest({
        linearIssueUrl: "https://linear.app/team/issue/TEAM-42/some-slug",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "Linear issue not found: TEAM-42",
    });
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  describe("when the Linear issue changed its key", () => {
    const ISSUE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const OTHER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const linked = (id: string, linear_issue_id: string, workspace_id = WORKSPACE_ID) => ({
      id,
      linear_issue_id,
      workspace_id,
    });

    async function createFor(linkedSessions: ReturnType<typeof linked>[], restart = false) {
      setupAccess(undefined, { execute_pinned_definition: false });
      mocked.createSupabaseAdminClient.mockReturnValue(
        buildAdminMock({ firstRepository: makeRepository(REPOSITORY_ID), linkedSessions }),
      );
      mocked.fetchLinearIssue.mockResolvedValue({
        description: "",
        id: ISSUE_ID,
        identifier: "OPS-5",
        previousIdentifiers: ["ENG-1", "WEB-9"],
        title: "Moved issue",
        url: "https://linear.app/acme/issue/OPS-5/moved-issue",
      });
      const response = await POST(
        makeRequest({
          linearIssueUrl: "https://linear.app/acme/issue/OPS-5/moved-issue",
          workspaceId: WORKSPACE_ID,
          ...(restart ? { requestId: ATTACHMENT_ID, restartOfSessionId: STAGE_ID } : {}),
        }),
      );
      expect(response.status).toBe(201);
      return mocked.createSessionWithFirstJob.mock.lastCall![0].linearIssueId as string;
    }

    // The unique index and the restart transaction compare this value, so it has to be the one
    // that the issue's session already stores.
    it.each([
      ["its earlier key", "ENG-1"],
      ["an older key", "WEB-9"],
      ["its Linear id", ISSUE_ID],
    ])("creates and restarts under %s when a session holds the issue by it", async (_by, held) => {
      expect(await createFor([linked(OTHER_ID, held)])).toBe(held);
      expect(await createFor([linked(STAGE_ID, held)], true)).toBe(held);
    });

    it("uses the current key when no session in this workspace holds the issue", async () => {
      expect(await createFor([])).toBe("OPS-5");
      expect(
        await createFor([linked(OTHER_ID, "ENG-2"), linked(OTHER_ID, "ENG-1", FACTORY_ID)]),
      ).toBe("OPS-5");
    });

    it("prefers the current key, then the restarted session's, when several sessions hold it", async () => {
      const held = [linked(OTHER_ID, "ENG-1"), linked(STAGE_ID, "WEB-9")];
      expect(await createFor(held, true)).toBe("WEB-9");
      expect(await createFor([...held, linked(ATTACHMENT_ID, "OPS-5")], true)).toBe("OPS-5");
    });
  });

  it("says that the Linear issue already has a session", async () => {
    mocked.createSessionWithFirstJob.mockRejectedValueOnce({
      code: "23505",
      message:
        'duplicate key value violates unique constraint "sessions_workspace_linear_issue_idx"',
    });
    const response = await POST(
      makeRequest({
        linearIssueUrl: "https://linear.app/team/issue/TEAM-42/some-slug",
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      code: "linear_issue_already_linked",
      error: "This Linear issue already has a session. Search for TEAM-42 to find it.",
    });
  });

  it("pins an explicitly selected repository via point lookup", async () => {
    const response = await POST(
      makeRequest({
        githubRepositoryId: REPOSITORY_ID,
        promptMd: "Add SSO",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({ githubRepositoryId: REPOSITORY_ID }),
    );
  });

  it("prefers the primary workspace repository", async () => {
    const secondRepositoryId = "66666666-6666-4666-8666-666666666666";
    mocked.createSupabaseAdminClient.mockReturnValue(
      buildAdminMock({
        firstRepository: makeRepository(REPOSITORY_ID),
        primaryRepositoryId: secondRepositoryId,
        repositoriesById: {
          [REPOSITORY_ID]: makeRepository(REPOSITORY_ID),
          [secondRepositoryId]: makeRepository(secondRepositoryId),
        },
      }),
    );

    await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledWith(
      expect.objectContaining({ githubRepositoryId: secondRepositoryId }),
    );
  });

  it("rejects unavailable or cross-workspace repositories before mutation", async () => {
    const response = await POST(
      makeRequest({
        githubRepositoryId: "77777777-7777-4777-8777-777777777777",
        promptMd: "Add SSO",
        workspaceId: WORKSPACE_ID,
      }),
    );

    expect(response.status).toBe(400);
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("blocks create when the configured repository is archived and no active fallback exists", async () => {
    mocked.createSupabaseAdminClient.mockReturnValue(
      buildAdminMock({
        firstRepository: null,
        primaryRepositoryId: ARCHIVED_REPOSITORY_ID,
        repositoriesById: {
          [ARCHIVED_REPOSITORY_ID]: makeRepository(ARCHIVED_REPOSITORY_ID, true),
        },
      }),
    );
    mocked.assertSessionFirstRunReady.mockImplementation(() => {
      throw new WallieActionError({
        code: "repository_archived",
        message: "Wallie cannot start a run against an archived repository.",
        statusCode: 422,
      });
    });

    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      code: "repository_archived",
      error: "Wallie cannot start a run against an archived repository.",
    });
    expect(mocked.assertSessionFirstRunReady).toHaveBeenCalledWith(
      expect.objectContaining({
        repository: expect.objectContaining({
          id: ARCHIVED_REPOSITORY_ID,
          isArchived: true,
        }),
      }),
    );
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("returns the selected provider when its capability check is stale", async () => {
    mocked.assertSessionSandboxCapabilityReady.mockRejectedValueOnce(
      new WallieActionError({
        code: "sandbox_capability_check_stale",
        message: "Run a successful E2B capability check before starting Wallie.",
        provider: "e2b",
        statusCode: 422,
      }),
    );

    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      code: "sandbox_capability_check_stale",
      error: "Run a successful E2B capability check before starting Wallie.",
      provider: "e2b",
    });
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("rejects incomplete onboarding before mutation", async () => {
    setupAccess({ selected_github_repository_id: null, status: "in_progress" });

    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(409);
    expect(mocked.createSessionWithFirstJob).not.toHaveBeenCalled();
  });

  it("does not attempt compensating writes when the transaction fails", async () => {
    mocked.createSessionWithFirstJob.mockRejectedValueOnce(new Error("queue failed"));

    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "queue failed" });
    expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(1);
  });

  it("returns a conflict when the transaction cannot resolve a pipeline stage", async () => {
    mocked.createSessionWithFirstJob.mockRejectedValueOnce({
      code: "P0002",
      message: "Workspace has no selected or default pipeline configured",
    });

    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Workspace has no selected or default pipeline configured",
    });
  });

  it.each([
    {
      sqlState: "P0011",
      status: 409,
      code: "factory_archived",
      error: "Restore the archived factory before starting a session.",
    },
    {
      sqlState: "42501",
      status: 403,
      code: "factory_access_denied",
      error: "You cannot start a session with the selected factory resources.",
    },
  ])("returns a $status for factory admission SQLSTATE $sqlState", async (outcome) => {
    mocked.createSessionWithFirstJob.mockRejectedValueOnce({
      code: outcome.sqlState,
      message: "Internal admission details.",
    });

    const response = await POST(makeRequest({ promptMd: "Add SSO", workspaceId: WORKSPACE_ID }));

    expect(response.status).toBe(outcome.status);
    await expect(response.json()).resolves.toEqual({ code: outcome.code, error: outcome.error });
  });
});
