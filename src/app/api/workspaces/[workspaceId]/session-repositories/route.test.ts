import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  loadActiveFactoryExecution: vi.fn(),
  loadBrowserSessionFactories: vi.fn(),
  loadPipelineWithStages: vi.fn(),
  loadSessionRepositoryOptionsWithPrimary: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadActiveFactoryExecution: mocked.loadActiveFactoryExecution,
}));

vi.mock("@/lib/sessions/browser-factory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sessions/browser-factory")>()),
  loadBrowserSessionFactories: mocked.loadBrowserSessionFactories,
}));

vi.mock("@/features/sessions/repository-options", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/sessions/repository-options")>();
  return {
    ...actual,
    loadSessionRepositoryOptionsWithPrimary: mocked.loadSessionRepositoryOptionsWithPrimary,
  };
});

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

vi.mock("@/lib/pipeline/stages", () => ({
  loadPipelineWithStages: mocked.loadPipelineWithStages,
}));

import { GET } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const DEFAULT_FACTORY_ID = "00000000-0000-4000-8000-000000000009";
const BENCH_FACTORY_ID = "00000000-0000-4000-8000-000000000010";

function factoryRequest(factoryId = DEFAULT_FACTORY_ID) {
  return new Request(`http://localhost?factoryId=${factoryId}`);
}

function routeContext(workspaceId = WORKSPACE_ID) {
  return { params: Promise.resolve({ workspaceId }) };
}

function grantAccess(
  selectedGithubRepositoryId: string | null = "repo-selected",
  role: "admin" | "member" = "member",
) {
  const onboardingQuery = {
    eq: vi.fn(() => onboardingQuery),
    maybeSingle: vi.fn(async () => ({
      data: { selected_github_repository_id: selectedGithubRepositoryId },
      error: null,
    })),
    select: vi.fn(() => onboardingQuery),
  };
  const supabase = { from: vi.fn<(table: string) => unknown>(() => onboardingQuery) };
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: "member-id", kind: "human", is_active: true, role },
      supabase,
      user: { id: "user-1" },
      workspace: { id: WORKSPACE_ID, name: "Wallie", slug: "wallie" },
    },
    ok: true,
  });
  return supabase;
}

describe("session repositories route", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  beforeEach(() => {
    mocked.loadActiveFactoryExecution.mockResolvedValue(null);
    mocked.loadBrowserSessionFactories
      .mockReset()
      .mockResolvedValue([
        { id: DEFAULT_FACTORY_ID, isDefault: true, name: "Default factory", status: "active" },
      ]);
    mocked.loadPipelineWithStages.mockResolvedValue({
      id: "pipeline-1",
      isDefault: true,
      name: "Default",
      operatingRulesMd: "",
      stages: [
        {
          anyoneCanApprove: true,
          approverMemberIds: [],
          description: "Plan the work",
          id: "stage-1",
          name: "Plan",
          pipelineId: "pipeline-1",
          position: 1,
          promptTemplateMd: "",
          slug: "plan",
        },
      ],
    });
  });

  it("returns options and derives the default without another repository lookup", async () => {
    const supabase = grantAccess();
    mocked.loadSessionRepositoryOptionsWithPrimary.mockResolvedValue({
      primaryGithubRepositoryId: "repo-primary",
      repositoryOptions: [
        { fullName: "acme/primary", id: "repo-primary" },
        { fullName: "acme/selected", id: "repo-selected" },
      ],
    });

    const response = await GET(factoryRequest(), routeContext());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      canAutoApprovePlanStage: true,
      defaultGithubRepositoryId: "repo-primary",
      factoryId: DEFAULT_FACTORY_ID,
      linearIssueLinking: true,
      pipelineId: "pipeline-1",
      repositoryOptions: [
        { fullName: "acme/primary", id: "repo-primary" },
        { fullName: "acme/selected", id: "repo-selected" },
      ],
      stageOptions: [
        { description: "Plan the work", id: "stage-1", name: "Plan", position: 1, slug: "plan" },
      ],
    });
    expect(mocked.loadSessionRepositoryOptionsWithPrimary).toHaveBeenCalledTimes(1);
    expect(mocked.loadSessionRepositoryOptionsWithPrimary).toHaveBeenCalledWith({
      factoryId: DEFAULT_FACTORY_ID,
      supabase,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("does not use legacy options when the requested factory needs publication", async () => {
    const supabase = grantAccess(null, "admin");
    mocked.loadBrowserSessionFactories.mockResolvedValueOnce([
      { id: BENCH_FACTORY_ID, isDefault: false, name: "Bench factory", status: "active" },
    ]);
    const response = await GET(
      new Request(`http://localhost?factoryId=${BENCH_FACTORY_ID}`),
      routeContext(),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      code: "factory_definition_required",
      error: "Publish a factory definition before starting a session here.",
      setupHref: `/w/wallie/definition?factory=${BENCH_FACTORY_ID}#factory-setup`,
    });
    expect(mocked.loadActiveFactoryExecution).toHaveBeenCalledExactlyOnceWith(
      supabase,
      WORKSPACE_ID,
      BENCH_FACTORY_ID,
    );
    expect(mocked.loadSessionRepositoryOptionsWithPrimary).not.toHaveBeenCalled();
    expect(mocked.loadPipelineWithStages).not.toHaveBeenCalled();
  });

  it.each([
    ["", 400],
    ["all", 400],
    [`${BENCH_FACTORY_ID}&factoryId=${DEFAULT_FACTORY_ID}`, 400],
    [BENCH_FACTORY_ID, 404],
  ])(
    "rejects invalid or inaccessible factory scope %s without fetching options",
    async (query, status) => {
      grantAccess();
      mocked.loadBrowserSessionFactories.mockResolvedValueOnce([]);
      const response = await GET(
        new Request(`http://localhost?factoryId=${query}`),
        routeContext(),
      );
      expect(response.status).toBe(status);
      expect(mocked.loadActiveFactoryExecution).not.toHaveBeenCalled();
      expect(mocked.loadSessionRepositoryOptionsWithPrimary).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      [
        { id: "repo-alternate", full_name: "acme/alternate" },
        { id: "repo-pinned", full_name: "acme/pinned" },
      ],
    ],
    [[{ id: "repo-alternate", full_name: "acme/alternate" }]],
  ])("projects only the active writable repository rows %j", async (repositories) => {
    const supabase = grantAccess();
    const pinnedQuery = {
      select: vi.fn(() => pinnedQuery),
      eq: vi.fn(() => pinnedQuery),
      in: vi.fn(() => pinnedQuery),
      order: vi.fn(async () => ({ data: repositories, error: null })),
      maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    };
    supabase.from.mockReturnValue(pinnedQuery);
    mocked.loadActiveFactoryExecution.mockResolvedValueOnce({
      canonicalDigest: "a".repeat(64),
      factoryId: DEFAULT_FACTORY_ID,
      implementationAgent: { agentId: "configured-agent" },
      pipelineId: "compiled-pipeline",
      repositoryId: "repo-pinned",
      writableRepositoryIds: ["repo-alternate"],
      readContextRepositoryIds: ["repo-context"],
      stages: [
        { id: "stage-2", name: "Compile", description: "First compiled stage" },
        { id: "stage-1", name: "Ship", description: "Second compiled stage" },
      ],
    });

    const response = await GET(factoryRequest(), routeContext());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      canDraftSpecification: true,
      defaultGithubRepositoryId: "repo-pinned",
      factoryDefinitionDigest: "a".repeat(64),
      factoryId: DEFAULT_FACTORY_ID,
      linearIssueLinking: true,
      pipelineId: "compiled-pipeline",
      repositoryOptions: repositories.map(({ id, full_name }) => ({ id, fullName: full_name })),
      stageOptions: [
        { id: "stage-2", name: "Compile", description: "First compiled stage", position: 1 },
        { id: "stage-1", name: "Ship", description: "Second compiled stage", position: 2 },
      ],
    });
    expect(mocked.loadActiveFactoryExecution).toHaveBeenCalledExactlyOnceWith(
      supabase,
      WORKSPACE_ID,
      DEFAULT_FACTORY_ID,
    );
    expect(mocked.loadSessionRepositoryOptionsWithPrimary).not.toHaveBeenCalled();
    expect(mocked.loadPipelineWithStages).not.toHaveBeenCalled();
    expect(supabase.from.mock.calls).toEqual([["github_repositories"], ["renamed_plan_stages"]]);
    expect(pinnedQuery.in).toHaveBeenCalledWith("id", ["repo-pinned", "repo-alternate"]);
  });

  it.each([
    { active: [], canAutoApprovePlanStage: true },
    { active: [{ id: "listed" }], canAutoApprovePlanStage: undefined },
  ])(
    "offers an admin plan auto-approval only when no listed approver is active ($active)",
    async ({ active, canAutoApprovePlanStage }) => {
      const supabase = grantAccess("repo-pinned", "admin");
      const members = { eq: () => members, in: async () => ({ data: active, error: null }) };
      const repositories = {
        eq: () => repositories,
        in: () => repositories,
        order: async () => ({ data: [{ id: "repo-pinned", full_name: "a/b" }], error: null }),
      };
      supabase.from.mockImplementation((table) => ({
        select: () => (table === "workspace_members" ? members : repositories),
      }));
      mocked.loadActiveFactoryExecution.mockResolvedValueOnce({
        canonicalDigest: "a".repeat(64),
        factoryId: DEFAULT_FACTORY_ID,
        pipelineId: "compiled-pipeline",
        repositoryId: "repo-pinned",
        stages: [
          { anyoneCanApprove: false, approverMemberIds: ["removed", "listed"], slug: "plan" },
        ],
      });

      const response = await GET(factoryRequest(), routeContext());

      expect((await response.json()).canAutoApprovePlanStage).toBe(canAutoApprovePlanStage);
    },
  );

  it.each(["live", "published"] as const)(
    "offers auto-approval of a renamed plan stage of a %s pipeline",
    async (source) => {
      const stage = (id: string, name: string, position: number) => ({
        anyoneCanApprove: true,
        approverMemberIds: [],
        description: "",
        id,
        name,
        position,
        slug: name.toLowerCase(),
      });
      const stages = [stage("stage-build", "Build", 1), stage("stage-spec", "Spec", 2)];
      const options = async (recorded: { stage_id: string } | null) => {
        const supabase = grantAccess();
        const repositories = {
          eq: () => repositories,
          in: () => repositories,
          order: async () => ({ data: [{ id: "repo-pinned", full_name: "a/b" }], error: null }),
        };
        const renamed = {
          eq: vi.fn(() => renamed),
          maybeSingle: async () => ({ data: recorded, error: null }),
        };
        const otherTables = supabase.from.getMockImplementation()!;
        supabase.from.mockImplementation((table) => {
          if (table === "renamed_plan_stages") return { select: () => renamed };
          return table === "github_repositories"
            ? { select: () => repositories }
            : otherTables(table);
        });
        if (source === "published") {
          mocked.loadActiveFactoryExecution.mockResolvedValueOnce({
            canonicalDigest: "a".repeat(64),
            factoryId: "factory-1",
            pipelineId: "pipeline-1",
            repositoryId: "repo-pinned",
            stages,
          });
        } else {
          mocked.loadPipelineWithStages.mockResolvedValueOnce({
            id: "pipeline-1",
            stages,
          });
          mocked.loadSessionRepositoryOptionsWithPrimary.mockResolvedValueOnce({
            primaryGithubRepositoryId: null,
            repositoryOptions: [],
          });
        }
        const response = await GET(factoryRequest(), routeContext());
        expect(renamed.eq).toHaveBeenCalledExactlyOnceWith("pipeline_id", "pipeline-1");
        const { canAutoApprovePlanStage, renamedPlanStageId } = await response.json();
        return { canAutoApprovePlanStage, renamedPlanStageId };
      };

      expect(await options({ stage_id: "stage-spec" })).toEqual({
        canAutoApprovePlanStage: true,
        renamedPlanStageId: "stage-spec",
      });
      // No other stage stands in for a plan stage that was removed or never existed.
      const notOffered = { canAutoApprovePlanStage: undefined, renamedPlanStageId: undefined };
      expect(await options({ stage_id: "stage-removed" })).toEqual(notOffered);
      expect(await options(null)).toEqual(notOffered);
    },
  );

  it.each(["admin", "member"] as const)(
    "exposes reviewed stage choices only for an authorized %s",
    async (role) => {
      const supabase = grantAccess("repo-pinned", role);
      const stageId = "00000000-0000-4000-8000-000000000005";
      const classId = "00000000-0000-4000-8000-000000000006";
      const ruleId = "00000000-0000-4000-8000-000000000007";
      const configuration = {
        agentId: "00000000-0000-4000-8000-000000000008",
        qualificationId: "00000000-0000-4000-8000-000000000009",
        definitionRevisionId: "00000000-0000-4000-8000-000000000010",
        experimentId: "00000000-0000-4000-8000-000000000011",
        modelKey: "openai/gpt-4.1",
        workerRuntime: "node",
        harness: "codex",
      };
      const repos = {
        select: vi.fn(() => repos),
        eq: vi.fn(() => repos),
        in: vi.fn(() => repos),
        order: vi.fn(async () => ({
          data: [{ id: "repo-pinned", full_name: "a/b" }],
          error: null,
        })),
        maybeSingle: vi.fn(async () => ({ data: null, error: null })),
      };
      const review = {
        select: vi.fn(() => review),
        eq: vi.fn(() => review),
        maybeSingle: vi.fn(async () => ({
          data: {
            reviewed_targets: [
              { ruleId, target: "primary", configuration },
              { ruleId: null, target: "unmatched_fallback", configuration },
            ],
          },
          error: null,
        })),
      };
      const canary = {
        select: vi.fn(() => canary),
        eq: vi.fn(() => canary),
        maybeSingle: vi.fn(async () => ({ data: null, error: null })),
      };
      supabase.from.mockImplementation((table) => {
        if (table === "factory_routing_activations") return review;
        if (table === "factory_routing_canaries") return canary;
        return repos;
      });
      mocked.loadActiveFactoryExecution.mockResolvedValueOnce({
        activationNumber: 7,
        canonicalDigest: "a".repeat(64),
        factoryId: DEFAULT_FACTORY_ID,
        pipelineId: "compiled-pipeline",
        repositoryId: "repo-pinned",
        stages: [{ id: stageId, slug: "compile", name: "Compile", description: "" }],
        modelRouting: {
          taskClasses: [{ id: classId, slug: "compile", name: "Compile task" }],
          rules: [{ id: ruleId, taskClassId: classId }],
        },
      });

      const response = await GET(factoryRequest(), routeContext());
      expect(response.status).toBe(200);
      const body = await response.json();
      if (role === "admin") {
        expect(review.eq.mock.calls).toEqual([
          ["workspace_id", WORKSPACE_ID],
          ["factory_id", DEFAULT_FACTORY_ID],
          ["activation_number", 7],
        ]);
        expect(body.routingOverrideOptions).toEqual({
          activationNumber: 7,
          targets: [
            {
              stageId,
              ruleId,
              target: "primary",
              modelKey: "openai/gpt-4.1",
              workerRuntime: "node",
              harness: "codex",
              definitionRevisionId: configuration.definitionRevisionId,
            },
          ],
        });
      } else {
        expect(review.select).not.toHaveBeenCalled();
        expect(body.routingOverrideOptions).toBeUndefined();
      }
    },
  );

  it.each([
    ["github_repositories", true],
    ["factory_routing_activations", true],
    ["workspace_onboarding", false],
  ])("answers a failed %s read without the database's message", async (failing, pinned) => {
    const message = `permission denied for table ${failing}`;
    const supabase = grantAccess("repo-pinned", "admin");
    supabase.from.mockImplementation((table) => {
      const read = async () =>
        table === failing
          ? { data: null, error: { code: "42501", message } }
          : {
              data: table === "github_repositories" ? [{ id: "repo", full_name: "a/b" }] : null,
              error: null,
            };
      const query = {
        eq: () => query,
        in: () => query,
        maybeSingle: read,
        order: read,
        select: () => query,
      };
      return query;
    });
    mocked.loadSessionRepositoryOptionsWithPrimary.mockResolvedValue({
      primaryGithubRepositoryId: null,
      repositoryOptions: [],
    });
    if (pinned) {
      mocked.loadActiveFactoryExecution.mockResolvedValueOnce({
        activationNumber: 7,
        factoryId: DEFAULT_FACTORY_ID,
        modelRouting: { rules: [], taskClasses: [] },
        pipelineId: "compiled-pipeline",
        repositoryId: "repo-pinned",
        stages: [],
      });
    }

    const response = await GET(factoryRequest(), routeContext());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Couldn’t load the session options. Try again.",
    });
  });

  it("returns the authorized empty option set", async () => {
    grantAccess(null);
    mocked.loadSessionRepositoryOptionsWithPrimary.mockResolvedValue({
      primaryGithubRepositoryId: null,
      repositoryOptions: [],
    });

    const response = await GET(factoryRequest(), routeContext());

    await expect(response.json()).resolves.toEqual({
      canAutoApprovePlanStage: true,
      defaultGithubRepositoryId: null,
      factoryId: DEFAULT_FACTORY_ID,
      linearIssueLinking: true,
      pipelineId: "pipeline-1",
      repositoryOptions: [],
      stageOptions: [
        { description: "Plan the work", id: "stage-1", name: "Plan", position: 1, slug: "plan" },
      ],
    });
  });

  it("refuses a factory without pipeline stages", async () => {
    grantAccess(null);
    mocked.loadPipelineWithStages.mockResolvedValue(null);
    mocked.loadSessionRepositoryOptionsWithPrimary.mockResolvedValue({
      primaryGithubRepositoryId: null,
      repositoryOptions: [],
    });

    const response = await GET(factoryRequest(), routeContext());

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ code: "factory_pipeline_unavailable" });
  });

  it("refuses a published definition without a usable repository", async () => {
    const supabase = grantAccess();
    const query = {
      eq: () => query,
      in: () => query,
      order: async () => ({ data: [], error: null }),
      select: () => query,
    };
    supabase.from.mockReturnValue(query);
    mocked.loadActiveFactoryExecution.mockResolvedValueOnce({
      factoryId: DEFAULT_FACTORY_ID,
      repositoryId: "repo-pinned",
      stages: [],
    });

    const response = await GET(factoryRequest(), routeContext());

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      code: "factory_repository_unavailable",
    });
  });

  it("requires workspace access before loading repositories", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      error: "Workspace not found.",
      ok: false,
      status: 404,
    });

    const response = await GET(factoryRequest(), routeContext());

    expect(response.status).toBe(404);
    expect(mocked.loadSessionRepositoryOptionsWithPrimary).not.toHaveBeenCalled();
  });
});
