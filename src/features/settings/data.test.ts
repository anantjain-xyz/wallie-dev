import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createWorkspaceOnboardingSnapshot: vi.fn(),
  loadAuthenticatedWorkspaceContext: vi.fn(),
  loadWorkspaceSandboxOverview: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  timingNames: [] as string[],
}));

vi.mock("next/navigation", () => ({ notFound: mocked.notFound }));

vi.mock("@/features/onboarding/data", () => ({
  createWorkspaceOnboardingSnapshot: mocked.createWorkspaceOnboardingSnapshot,
}));

vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: mocked.loadAuthenticatedWorkspaceContext,
}));

vi.mock("@/lib/server-timing", () => ({
  approximatePayloadSizeBytes: () => 1,
  withServerTiming: async (
    name: string,
    _metadata: unknown,
    operation: (timing: {
      segment<T>(segmentName: string, segmentOperation: () => PromiseLike<T> | T): Promise<T>;
    }) => Promise<unknown>,
  ) => {
    mocked.timingNames.push(name);
    return operation({
      async segment<T>(_segmentName: string, segmentOperation: () => PromiseLike<T> | T) {
        return segmentOperation();
      },
    });
  },
}));

vi.mock("@/lib/storage/workspace-avatar", () => ({
  getWorkspaceAvatarUrl: (path: string | null) => (path ? `https://cdn.example.com/${path}` : null),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxOverview: mocked.loadWorkspaceSandboxOverview,
}));

import { onboardingData as onboardingFixture } from "@/features/onboarding/fixtures";
import { loadSettingsPageData, mapWorkspaceUsageRow } from "@/features/settings/data";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

const user = { id: "user-1" };
const workspace = {
  avatar_path: "workspace/avatar.png",
  deletion_requested_at: null,
  id: "workspace-1",
  name: "Northwind",
  slug: "northwind",
};
const github = {
  installation: null,
  missingAppKeys: [],
  missingWebhookKeys: [],
  primaryProfile: null,
  repositories: [],
};

function onboardingData(role: "admin" | "member" | "owner") {
  return onboardingFixture({
    agentConfig: {},
    canManage: role === "admin" || role === "owner",
    currentMember: { id: "member-1", role },
    github,
    pipeline: null,
    workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug },
  });
}

function buildSupabase(input: {
  member: {
    id: string;
    is_active: boolean;
    kind: "human" | "system";
    role: "admin" | "member" | "owner";
  } | null;
  usageResult: Promise<{ data: unknown; error: unknown }>;
  profileResult?: Promise<{ data: unknown; error: unknown }>;
  workspaceMembersResult?: Promise<{ data: unknown[] | null; error: { message: string } | null }>;
}) {
  const usageMaybeSingle = vi.fn(() => input.usageResult);
  const workspaceMembersOrder = vi.fn(() => input.workspaceMembersResult);
  const workspaceMembersEq = vi.fn(() => ({
    eq: workspaceMembersEq,
    order: workspaceMembersOrder,
  }));
  const workspaceMembersSelect = vi.fn(() => ({ eq: workspaceMembersEq }));
  const profileEq = vi.fn(() => ({
    maybeSingle: () => input.profileResult ?? Promise.resolve({ data: null, error: null }),
  }));
  const profileSelect = vi.fn(() => ({ eq: profileEq }));
  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "profiles") return { select: profileSelect };
      if (table === "workspace_members" && input.workspaceMembersResult) {
        return { select: workspaceMembersSelect };
      }
      throw new Error(`Unexpected duplicate Settings query: ${table}`);
    }),
    rpc: vi.fn(() => ({ maybeSingle: usageMaybeSingle })),
  };

  return {
    currentMember: input.member,
    profileEq,
    profileSelect,
    supabase,
    usageMaybeSingle,
    workspaceMembersEq,
    workspaceMembersOrder,
    workspaceMembersSelect,
  };
}

function buildAdmin(invitationResult: Promise<{ data: unknown[]; error: unknown }>) {
  return {
    from: vi.fn((table: string) => {
      if (table !== "workspace_invitations") throw new Error(`Unexpected table: ${table}`);
      return {
        eq() {
          return this;
        },
        order: vi.fn(() => invitationResult),
        select() {
          return this;
        },
      };
    }),
  };
}

describe("loadSettingsPageData", () => {
  afterEach(() => {
    vi.clearAllMocks();
    mocked.timingNames.length = 0;
  });

  it("reuses one authenticated access context and lets the first section resolve independently", async () => {
    const githubResult = deferred<typeof github>();
    const setupResult = deferred<ReturnType<typeof onboardingData>>();
    const usageResult = deferred<{ data: unknown; error: unknown }>();
    const invitationResult = deferred<{ data: unknown[]; error: unknown }>();
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "owner" },
      usageResult: usageResult.promise,
    });
    const admin = buildAdmin(invitationResult.promise);

    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.createWorkspaceOnboardingSnapshot.mockReturnValue({
      data: setupResult.promise,
      github: githubResult.promise,
    });

    const loader = await loadSettingsPageData(workspace.slug);
    let setupSettled = false;
    let usageSettled = false;
    let invitationsSettled = false;
    void loader.setupData.then(() => {
      setupSettled = true;
    });
    void loader.usage.then(() => {
      usageSettled = true;
    });
    void loader.workspaceInvitations.then(() => {
      invitationsSettled = true;
    });

    githubResult.resolve(github);

    await expect(loader.initialData).resolves.toMatchObject({
      canManage: true,
      currentMember: { id: "member-1", role: "owner" },
      github,
      workspace: { id: workspace.id, slug: workspace.slug },
    });
    expect(setupSettled).toBe(false);
    expect(usageSettled).toBe(false);
    expect(invitationsSettled).toBe(false);
    expect(mocked.loadAuthenticatedWorkspaceContext).toHaveBeenCalledTimes(1);
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocked.createWorkspaceOnboardingSnapshot).toHaveBeenCalledTimes(1);
    expect(mocked.createWorkspaceOnboardingSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ currentMember: expect.any(Object), supabase, user, workspace }),
    );
    expect(supabase.rpc).toHaveBeenCalledWith("get_workspace_usage", {
      target_workspace_id: workspace.id,
    });
    expect(mocked.timingNames).toEqual([
      "settings.loader",
      "settings.section.github",
      "settings.section.setup",
      "settings.section.usage",
      "settings.section.invitations",
    ]);

    setupResult.resolve(onboardingData("owner"));
    usageResult.resolve({
      data: {
        total_cost_usd: 1.25,
        total_input_tokens: 120,
        total_output_tokens: 30,
        total_runs: 2,
      },
      error: null,
    });
    invitationResult.resolve({ data: [], error: null });
    await Promise.all([loader.setupData, loader.usage, loader.workspaceInvitations]);
  });

  it("preserves member visibility by skipping privileged invitation loading", async () => {
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "member" },
      usageResult: Promise.resolve({
        data: {
          total_cost_usd: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
          total_runs: 0,
        },
        error: null,
      }),
    });
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createWorkspaceOnboardingSnapshot.mockReturnValue({
      data: Promise.resolve(onboardingData("member")),
      github: Promise.resolve(github),
    });

    const loader = await loadSettingsPageData(workspace.slug);

    await expect(loader.workspaceInvitations).resolves.toEqual({ asOf: 0, invitations: [] });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
    await Promise.all([loader.initialData, loader.setupData, loader.usage]);
  });

  it("does not start usage or invitation reads for the integrations scope", async () => {
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "owner" },
      usageResult: Promise.resolve({ data: null, error: null }),
    });
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createWorkspaceOnboardingSnapshot.mockReturnValue({
      data: Promise.resolve(onboardingData("owner")),
      github: Promise.resolve(github),
    });

    const loader = await loadSettingsPageData(workspace.slug, "integrations");

    await expect(loader.usage).resolves.toEqual({
      totalCostUsd: null,
      totalInputTokens: null,
      totalOutputTokens: null,
      totalRuns: 0,
      tokensUnavailable: true,
      costUnavailable: true,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    });
    await expect(loader.workspaceInvitations).resolves.toEqual({ asOf: 0, invitations: [] });
    expect(mocked.createWorkspaceOnboardingSnapshot).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
    await expect(loader.setupData).resolves.toMatchObject({
      setupHealth: {
        sandboxConnection: {
          connected: true,
          connectionRevision: "revision-vercel-1",
          provider: "vercel",
        },
      },
    });
    await loader.initialData;
  });

  it("loads workspace usage without an onboarding snapshot for the usage scope", async () => {
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "owner" },
      usageResult: Promise.resolve({
        data: {
          total_cost_usd: 2.5,
          total_input_tokens: 500,
          total_output_tokens: 100,
          total_runs: 4,
          tokens_unavailable: false,
          cost_unavailable: false,
          has_estimated_tokens: false,
          has_estimated_cost: false,
        },
        error: null,
      }),
    });
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });

    const loader = await loadSettingsPageData("acme", "usage");

    expect(mocked.loadAuthenticatedWorkspaceContext).toHaveBeenCalledWith("acme");
    expect(mocked.createWorkspaceOnboardingSnapshot).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(supabase.rpc).toHaveBeenCalledWith("get_workspace_usage", {
      target_workspace_id: workspace.id,
    });

    await expect(loader.initialData).resolves.toEqual({
      canManage: true,
      currentMember: { id: "member-1", role: "owner" },
      github: {
        installation: null,
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: null,
        repositories: [],
      },
      workspace: {
        avatarPath: workspace.avatar_path,
        avatarUrl: "https://cdn.example.com/workspace/avatar.png",
        deletionRequested: false,
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
      },
    });
    await expect(loader.setupData).resolves.toMatchObject({
      setupHealth: {
        sandboxConnection: {
          connected: false,
          connectionRevision: null,
          provider: "vercel",
          status: "missing",
        },
      },
      workspaceMembers: [],
    });
    await expect(loader.workspaceInvitations).resolves.toEqual({ asOf: 0, invitations: [] });
    await expect(loader.usage).resolves.toMatchObject({
      totalCostUsd: 2.5,
      totalInputTokens: 500,
      totalOutputTokens: 100,
      totalRuns: 4,
    });
  });

  it.each([null, "2026-12-21T00:00:00Z"])(
    "tells the workspace page whether deletion was requested (%s)",
    async (deletionRequestedAt) => {
      const { currentMember, supabase } = buildSupabase({
        member: { id: "member-1", is_active: true, kind: "human", role: "owner" },
        usageResult: Promise.resolve({ data: null, error: null }),
      });
      mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
        currentMember,
        supabase,
        user,
        workspace: { ...workspace, deletion_requested_at: deletionRequestedAt },
      });

      const loader = await loadSettingsPageData("acme", "personal");

      expect((await loader.initialData).workspace.deletionRequested).toBe(
        deletionRequestedAt !== null,
      );
    },
  );

  it("loads the workspace roster without personal data or the onboarding snapshot", async () => {
    const {
      currentMember,
      supabase,
      workspaceMembersEq,
      workspaceMembersOrder,
      workspaceMembersSelect,
    } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "owner" },
      usageResult: Promise.resolve({ data: null, error: null }),
      workspaceMembersResult: Promise.resolve({
        data: [
          {
            avatar_url: "https://cdn.example.com/ada.png",
            email: "ada@example.com",
            full_name: "Ada Lovelace",
            id: "member-1",
            role: "owner",
          },
        ],
        error: null,
      }),
    });
    const admin = buildAdmin(Promise.resolve({ data: [], error: null }));
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createSupabaseAdminClient.mockReturnValue(admin);

    const loader = await loadSettingsPageData("acme", "workspace");

    expect(mocked.loadAuthenticatedWorkspaceContext).toHaveBeenCalledWith("acme");
    expect(mocked.createWorkspaceOnboardingSnapshot).not.toHaveBeenCalled();
    expect(supabase.from).toHaveBeenCalledTimes(1);
    expect(supabase.from).toHaveBeenCalledWith("workspace_members");
    expect(supabase.from).not.toHaveBeenCalledWith("profiles");
    expect(mocked.loadWorkspaceSandboxOverview).not.toHaveBeenCalled();
    expect(workspaceMembersSelect).toHaveBeenCalledWith("id, full_name, email, avatar_url, role");
    expect(workspaceMembersEq).toHaveBeenNthCalledWith(1, "workspace_id", workspace.id);
    expect(workspaceMembersEq).toHaveBeenNthCalledWith(2, "kind", "human");
    expect(workspaceMembersEq).toHaveBeenNthCalledWith(3, "is_active", true);
    expect(workspaceMembersOrder).toHaveBeenCalledWith("full_name", { ascending: true });
    expect(supabase.rpc).not.toHaveBeenCalled();

    await expect(loader.initialData).resolves.toEqual({
      canManage: true,
      currentMember: { id: "member-1", role: "owner" },
      github: {
        installation: null,
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: null,
        repositories: [],
      },
      workspace: {
        avatarPath: workspace.avatar_path,
        avatarUrl: "https://cdn.example.com/workspace/avatar.png",
        deletionRequested: false,
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
      },
    });
    await expect(loader.setupData).resolves.toMatchObject({
      workspaceMembers: [
        {
          avatarUrl: "https://cdn.example.com/ada.png",
          email: "ada@example.com",
          fullName: "Ada Lovelace",
          id: "member-1",
          role: "owner",
        },
      ],
    });
    await expect(loader.workspaceInvitations).resolves.toEqual({
      asOf: expect.any(Number),
      invitations: [],
    });
    expect(loader.workspaceProfile).toBeUndefined();
    await expect(loader.usage).resolves.toMatchObject({ totalRuns: 0 });
  });

  it("propagates workspace_members query errors in the workspace scope", async () => {
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "member" },
      usageResult: Promise.resolve({ data: null, error: null }),
      workspaceMembersResult: Promise.resolve({
        data: null,
        error: { message: "permission denied" },
      }),
    });
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });

    const loader = await loadSettingsPageData("acme", "workspace");

    await expect(loader.setupData).rejects.toThrow(
      "Failed to load workspace members: permission denied",
    );
    expect(loader.workspaceProfile).toBeUndefined();
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("uses only the actor profile and safe sandbox readiness for Personal settings", async () => {
    const { currentMember, profileEq, profileSelect, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "member" },
      profileResult: Promise.resolve({
        data: { avatar_url: null, full_name: "Riley Park" },
        error: null,
      }),
      usageResult: Promise.resolve({ data: null, error: null }),
    });
    const matchKeys = vi.fn().mockResolvedValue({
      data: [
        { key: "agent_provider", value_json: "cursor" },
        { key: "agent_model", value_json: "auto" },
      ],
      error: null,
    });
    const eq = vi.fn(() => ({ in: matchKeys }));
    const select = vi.fn(() => ({ eq }));
    const admin = { from: vi.fn(() => ({ select })), rpc: vi.fn() };
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.loadWorkspaceSandboxOverview.mockResolvedValue({
      activeProvider: "e2b",
      connections: {
        e2b: {
          apiKeyPreview: "credential-preview-not-for-personal-settings",
          status: "connected",
        },
      },
      enabledProviders: ["e2b"],
    });

    const loader = await loadSettingsPageData("acme", "personal");

    expect(mocked.createWorkspaceOnboardingSnapshot).not.toHaveBeenCalled();
    expect(supabase.from).toHaveBeenCalledTimes(1);
    expect(supabase.from).toHaveBeenCalledWith("profiles");
    expect(profileSelect).toHaveBeenCalledWith("full_name, avatar_url");
    expect(profileEq).toHaveBeenCalledWith("id", user.id);
    expect(admin.from).toHaveBeenCalledExactlyOnceWith("workspace_agent_config");
    expect(eq).toHaveBeenCalledWith("workspace_id", workspace.id);
    expect(matchKeys).toHaveBeenCalledWith("key", ["agent_provider", "agent_model"]);
    expect(admin.rpc).not.toHaveBeenCalled();
    await expect(loader.personalProviderContext).resolves.toEqual({
      model: "auto",
      provider: "cursor",
      sandboxReady: true,
    });
    await expect(loader.workspaceProfile).resolves.toEqual({
      avatarUrl: null,
      fullName: "Riley Park",
    });
    await expect(loader.workspaceInvitations).resolves.toEqual({ asOf: 0, invitations: [] });
  });

  it.each([
    {
      enabledProviders: ["vercel", "e2b"],
      expected: true,
      name: "a connected provider that is not the workspace default",
    },
    {
      enabledProviders: ["vercel"],
      expected: false,
      name: "only a connected provider the deployment disabled",
    },
    {
      connections: {
        daytona: {
          lastValidationError: "Daytona API URL is not allowed by this Wallie deployment.",
          status: "error",
        },
        vercel: null,
      },
      enabledProviders: ["vercel", "daytona"],
      expected: false,
      name: "only a Daytona connection the deployment policy rejects",
    },
  ])("reports sandbox readiness for ChatGPT sign-in with $name", async (scenario) => {
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "member" },
      profileResult: Promise.resolve({ data: null, error: null }),
      usageResult: Promise.resolve({ data: null, error: null }),
    });
    const matchKeys = vi.fn().mockResolvedValue({ data: [], error: null });
    const admin = {
      from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(() => ({ in: matchKeys })) })) })),
      rpc: vi.fn(),
    };
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.loadWorkspaceSandboxOverview.mockResolvedValue({
      activeProvider: "vercel",
      connections: scenario.connections ?? { e2b: { status: "connected" }, vercel: null },
      enabledProviders: scenario.enabledProviders,
    });

    const loader = await loadSettingsPageData("acme", "personal");

    await expect(loader.personalProviderContext).resolves.toMatchObject({
      sandboxReady: scenario.expected,
    });
  });

  it("observes below-fold failures before the above-fold section resolves", async () => {
    const githubResult = deferred<typeof github>();
    const usageResult = deferred<{ data: unknown; error: unknown }>();
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: true, kind: "human", role: "member" },
      usageResult: usageResult.promise,
    });
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });
    mocked.createWorkspaceOnboardingSnapshot.mockReturnValue({
      data: Promise.resolve(onboardingData("member")),
      github: githubResult.promise,
    });
    const unhandledRejection = vi.fn();
    process.on("unhandledRejection", unhandledRejection);

    try {
      const loader = await loadSettingsPageData(workspace.slug);
      usageResult.reject(new Error("usage unavailable"));
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(unhandledRejection).not.toHaveBeenCalled();

      githubResult.resolve(github);
      await expect(loader.initialData).resolves.toMatchObject({ github });
      await expect(loader.usage).rejects.toThrow("usage unavailable");
    } finally {
      process.off("unhandledRejection", unhandledRejection);
    }
  });

  it("rejects inactive memberships before starting setup or below-fold queries", async () => {
    const { currentMember, supabase } = buildSupabase({
      member: { id: "member-1", is_active: false, kind: "human", role: "member" },
      usageResult: Promise.resolve({ data: null, error: null }),
    });
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      currentMember,
      supabase,
      user,
      workspace,
    });

    await expect(loadSettingsPageData(workspace.slug)).rejects.toThrow("not-found");
    expect(mocked.createWorkspaceOnboardingSnapshot).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe("mapWorkspaceUsageRow", () => {
  it("preserves known totals and explicit provenance coverage", () => {
    expect(
      mapWorkspaceUsageRow({
        total_cost_usd: 1.25,
        total_input_tokens: 200,
        total_output_tokens: 50,
        total_runs: 3,
        tokens_unavailable: true,
        cost_unavailable: false,
        has_estimated_tokens: true,
        has_estimated_cost: false,
      }),
    ).toEqual({
      totalCostUsd: 1.25,
      totalInputTokens: 200,
      totalOutputTokens: 50,
      totalRuns: 3,
      tokensUnavailable: true,
      costUnavailable: false,
      hasEstimatedTokens: true,
      hasEstimatedCost: false,
    });
  });

  it("never turns missing measurements into zero", () => {
    expect(mapWorkspaceUsageRow(null)).toEqual({
      totalCostUsd: null,
      totalInputTokens: null,
      totalOutputTokens: null,
      totalRuns: 0,
      tokensUnavailable: true,
      costUnavailable: true,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    });
  });
});
