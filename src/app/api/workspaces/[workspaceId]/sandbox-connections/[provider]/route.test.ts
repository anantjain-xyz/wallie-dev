import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { Tables } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  acquireSandboxConnectionMutationLock: vi.fn(),
  adoptSandboxProviderIfNoDefault: vi.fn(),
  cleanupReplacedSandboxAcquisitions: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  confirmConnectionSandboxCleanup: vi.fn().mockResolvedValue(undefined),
  listRunningSandboxes: vi.fn(),
  loadWorkspaceSandboxConnection: vi.fn(),
  loadWorkspaceSandboxOverview: vi.fn(),
  loadWorkspaceSandboxSettings: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  saveDaytonaSandboxConnection: vi.fn(),
  saveE2BSandboxConnection: vi.fn(),
  saveVercelSandboxConnection: vi.fn(),
  stopSandboxById: vi.fn(),
  stopWorkspaceOwnedSandboxes: vi.fn(),
  validateDaytonaSandboxCredentials: vi.fn(),
  validateE2BSandboxCredentials: vi.fn(),
  validateVercelSandboxCredentials: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));
vi.mock("@/lib/workspaces/deletion", () => ({
  cleanupReplacedSandboxAcquisitions: mocked.cleanupReplacedSandboxAcquisitions,
}));
vi.mock("@/lib/sandbox-connections/cleanup-receipts", () => ({
  confirmConnectionSandboxCleanup: mocked.confirmConnectionSandboxCleanup,
}));

vi.mock("@/lib/sandbox", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sandbox")>("@/lib/sandbox");
  return {
    ...actual,
    listRunningSandboxes: mocked.listRunningSandboxes,
    stopSandboxById: mocked.stopSandboxById,
  };
});

vi.mock("@/lib/sandbox-connections/server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sandbox-connections/server")>(
    "@/lib/sandbox-connections/server",
  );
  return {
    ...actual,
    acquireSandboxConnectionMutationLock: mocked.acquireSandboxConnectionMutationLock,
    adoptSandboxProviderIfNoDefault: mocked.adoptSandboxProviderIfNoDefault,
    loadWorkspaceSandboxConnection: mocked.loadWorkspaceSandboxConnection,
    loadWorkspaceSandboxOverview: mocked.loadWorkspaceSandboxOverview,
    loadWorkspaceSandboxSettings: mocked.loadWorkspaceSandboxSettings,
    saveDaytonaSandboxConnection: mocked.saveDaytonaSandboxConnection,
    saveE2BSandboxConnection: mocked.saveE2BSandboxConnection,
    stopWorkspaceOwnedSandboxes: mocked.stopWorkspaceOwnedSandboxes,
    validateDaytonaSandboxCredentials: mocked.validateDaytonaSandboxCredentials,
    validateE2BSandboxCredentials: mocked.validateE2BSandboxCredentials,
    validateVercelSandboxCredentials: mocked.validateVercelSandboxCredentials,
  };
});

vi.mock("@/lib/vercel-sandbox/server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/vercel-sandbox/server")>(
    "@/lib/vercel-sandbox/server",
  );
  return {
    ...actual,
    saveVercelSandboxConnection: mocked.saveVercelSandboxConnection,
  };
});

import {
  SandboxConnectionActiveWorkError,
  SandboxConnectionInvalidError,
  SandboxConnectionMutationInProgressError,
} from "@/lib/sandbox-connections/server";
import * as sandboxConnectionRoute from "./route";
import { DELETE, PUT } from "./route";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const connection = {
  credentials: { projectId: "project-1", teamId: "team-1", token: "secret" },
  provider: "vercel" as const,
  revision: "revision-1",
};
const adoptedSettings = {
  activeProvider: "vercel" as const,
  connections: { daytona: null, e2b: null, vercel: null },
  enabledProviders: ["vercel", "e2b", "daytona"],
  revision: 3,
  updatedAt: "2026-07-28T00:00:01.000Z",
};
const vercelPreview = {
  connectionRevision: "revision-2",
  lastValidatedAt: "2026-07-28T00:00:00.000Z",
  lastValidationError: null,
  projectId: connection.credentials.projectId,
  projectName: "wallie-sandboxes",
  status: "connected" as const,
  teamId: connection.credentials.teamId,
  tokenPreview: "secr…cret",
  updatedAt: "2026-07-28T00:00:00.000Z",
  workspaceId,
};

type SandboxRunRow = {
  agent_job_id?: string | null;
  attempt_count: number | null;
  sandbox_id: string | null;
  sandbox_provider?: string | null;
  sandbox_vercel_project_id?: string | null;
  sandbox_vercel_team_id?: string | null;
  status: string;
  workspace_id: string;
};

type SandboxCheckRow = {
  checked_at?: string;
  sandbox_id: string | null;
  sandbox_provider?: string | null;
  sandbox_vercel_project_id?: string | null;
  sandbox_vercel_team_id?: string | null;
  status: string;
  workspace_id: string;
};

function context(provider: string) {
  return { params: Promise.resolve({ provider, workspaceId }) };
}

function jsonRequest(provider: string, method: "PUT", body: unknown) {
  return new Request(
    `http://localhost/api/workspaces/${workspaceId}/sandbox-connections/${provider}`,
    {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      method,
    },
  );
}

function mockAccess(ok = true) {
  mocked.requireWorkspaceAccessById.mockResolvedValue(
    ok
      ? {
          context: {
            currentMember: { id: memberId, role: "owner" },
            workspace: { id: workspaceId },
          },
          ok: true,
        }
      : {
          error: "Workspace admin access is required for this action.",
          ok: false,
          status: 403,
        },
  );
}

function adminMock(
  options: {
    jobRows?: Array<Pick<Tables<"agent_jobs">, "id" | "attempt_count" | "status">>;
    heartbeats?: Array<Pick<Tables<"worker_heartbeats">, "active_job_ids" | "last_heartbeat_at">>;
    sandboxCheckRows?: SandboxCheckRow[];
    sandboxRunRows?: SandboxRunRow[];
  } = {},
) {
  const deletedTables: string[] = [];
  const deletedWorkspaceIds: string[] = [];
  const admin = {
    deletedTables,
    deletedWorkspaceIds,
    from: vi.fn((table: string) => {
      if (table === "agent_runs") {
        return {
          select: () => {
            const filters = new Map<string, unknown>();
            const builder = {
              eq: (column: string, value: unknown) => {
                filters.set(column, value);
                return builder;
              },
              in: (column: string, value: unknown) => {
                filters.set(column, value);
                return builder;
              },
              then: (resolve: (value: { data: SandboxRunRow[]; error: null }) => void) => {
                const sandboxIds = filters.get("sandbox_id");
                const rows = (options.sandboxRunRows ?? [])
                  .map((row) => ({
                    sandbox_provider: "vercel",
                    sandbox_vercel_project_id: connection.credentials.projectId,
                    sandbox_vercel_team_id: connection.credentials.teamId,
                    ...row,
                  }))
                  .filter(
                    (row) =>
                      row.sandbox_provider === filters.get("sandbox_provider") &&
                      row.sandbox_vercel_team_id === filters.get("sandbox_vercel_team_id") &&
                      row.sandbox_vercel_project_id === filters.get("sandbox_vercel_project_id") &&
                      (Array.isArray(sandboxIds) ? sandboxIds.includes(row.sandbox_id) : true),
                  );
                resolve({ data: rows, error: null });
              },
            };
            return builder;
          },
        };
      }

      if (table === "sandbox_capability_checks") {
        return {
          select: () => {
            const filters = new Map<string, unknown>();
            const builder = {
              eq: (column: string, value: unknown) => {
                filters.set(column, value);
                return builder;
              },
              in: (column: string, value: unknown) => {
                filters.set(column, value);
                return builder;
              },
              then: (resolve: (value: { data: SandboxCheckRow[]; error: null }) => void) => {
                const sandboxIds = filters.get("sandbox_id");
                const rows = (options.sandboxCheckRows ?? [])
                  .map((row) => ({
                    checked_at: new Date().toISOString(),
                    sandbox_provider: "vercel",
                    sandbox_vercel_project_id: connection.credentials.projectId,
                    sandbox_vercel_team_id: connection.credentials.teamId,
                    ...row,
                  }))
                  .filter(
                    (row) =>
                      row.sandbox_provider === filters.get("sandbox_provider") &&
                      row.sandbox_vercel_team_id === filters.get("sandbox_vercel_team_id") &&
                      row.sandbox_vercel_project_id === filters.get("sandbox_vercel_project_id") &&
                      (Array.isArray(sandboxIds) ? sandboxIds.includes(row.sandbox_id) : true),
                  );
                resolve({ data: rows, error: null });
              },
            };
            return builder;
          },
        };
      }

      if (table === "agent_jobs") {
        return {
          select: () => {
            const filters = new Map<string, unknown>();
            const builder = {
              in: (column: string, value: unknown) => {
                filters.set(column, value);
                return builder;
              },
              then: (
                resolve: (value: {
                  data: NonNullable<typeof options.jobRows>;
                  error: null;
                }) => void,
              ) => {
                resolve({
                  data: (options.jobRows ?? []).filter((row) =>
                    [...filters].every(
                      ([column, value]) =>
                        Array.isArray(value) && value.includes(row[column as keyof typeof row]),
                    ),
                  ),
                  error: null,
                });
              },
            };
            return builder;
          },
        };
      }

      if (table === "worker_heartbeats") {
        return {
          select: () => ({
            gte: (_column: string, cutoff: string) =>
              Promise.resolve({
                data: (options.heartbeats ?? []).filter((row) => row.last_heartbeat_at >= cutoff),
                error: null,
              }),
          }),
        };
      }

      return {
        delete: () => ({
          eq: async (_column: string, value: string) => {
            deletedTables.push(table);
            deletedWorkspaceIds.push(value);
            return { error: null };
          },
        }),
      };
    }),
  };
  return admin;
}

let releaseMutationLock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  const admin = adminMock();
  mocked.createSupabaseAdminClient.mockReturnValue(admin);
  releaseMutationLock = vi.fn().mockResolvedValue(undefined);
  mocked.acquireSandboxConnectionMutationLock.mockResolvedValue(releaseMutationLock);
  mocked.adoptSandboxProviderIfNoDefault.mockImplementation(async () => {
    // The default is adopted only after the provider mutation lock is released.
    expect(releaseMutationLock).toHaveBeenCalledOnce();
    return adoptedSettings;
  });
  mockAccess();
  mocked.loadWorkspaceSandboxConnection.mockResolvedValue({ connection, preview: vercelPreview });
  mocked.loadWorkspaceSandboxOverview.mockResolvedValue({
    activeProvider: "e2b",
    connections: { daytona: null, e2b: null, vercel: vercelPreview },
    enabledProviders: ["vercel", "e2b", "daytona"],
    revision: 2,
    updatedAt: null,
  });
  mocked.loadWorkspaceSandboxSettings.mockResolvedValue({
    activeProvider: "e2b",
    revision: 2,
    updatedAt: null,
  });
  mocked.listRunningSandboxes.mockResolvedValue([]);
  mocked.stopSandboxById.mockResolvedValue(undefined);
  mocked.validateDaytonaSandboxCredentials.mockResolvedValue({
    credentials: {
      apiKey: "daytona-secret",
      apiUrl: "https://app.daytona.io/api",
    },
    ok: true,
  });
  mocked.validateE2BSandboxCredentials.mockResolvedValue({ ok: true });
  mocked.validateVercelSandboxCredentials.mockResolvedValue({
    ok: true,
    projectName: vercelPreview.projectName,
  });
  mocked.saveDaytonaSandboxConnection.mockResolvedValue({
    apiKeyPreview: "daytona_…cret",
    apiUrl: "https://app.daytona.io/api",
    connectionRevision: "revision-daytona",
    lastValidatedAt: "2026-07-22T00:00:00.000Z",
    lastValidationError: null,
    status: "connected",
    target: null,
    updatedAt: "2026-07-22T00:00:00.000Z",
    workspaceId,
  });
  mocked.saveVercelSandboxConnection.mockResolvedValue(vercelPreview);
});

describe("/api/workspaces/[workspaceId]/sandbox-connections/[provider]", () => {
  it("exposes only mutation handlers", () => {
    expect(Object.keys(sandboxConnectionRoute).sort()).toEqual(["DELETE", "PUT"]);
  });

  it("requires manager access to save a Vercel connection", async () => {
    mockAccess(false);

    const response = await PUT(
      jsonRequest("vercel", "PUT", connection.credentials),
      context("vercel"),
    );

    expect(response.status).toBe(403);
    expect(mocked.acquireSandboxConnectionMutationLock).not.toHaveBeenCalled();
    expect(mocked.validateVercelSandboxCredentials).not.toHaveBeenCalled();
  });

  it("rejects invalid Vercel save payloads", async () => {
    const response = await PUT(jsonRequest("vercel", "PUT", { token: "" }), context("vercel"));

    expect(response.status).toBe(400);
    expect(mocked.adoptSandboxProviderIfNoDefault).not.toHaveBeenCalled();
    expect(mocked.validateVercelSandboxCredentials).not.toHaveBeenCalled();
    expect(mocked.saveVercelSandboxConnection).not.toHaveBeenCalled();
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it("answers 422 when Vercel rejects well-formed credentials, without saving", async () => {
    mocked.validateVercelSandboxCredentials.mockResolvedValueOnce({
      error: "Vercel rejected the token or team access.",
      ok: false,
      rejected: true,
    });

    const response = await PUT(
      jsonRequest("vercel", "PUT", connection.credentials),
      context("vercel"),
    );

    await expect(response.json()).resolves.toEqual({
      error: "Vercel rejected the token or team access.",
    });
    expect(response.status).toBe(422);
    expect(mocked.saveVercelSandboxConnection).not.toHaveBeenCalled();
  });

  it.each([
    ["a Vercel 5xx", "Vercel project validation failed with status 503."],
    ["a network error", "fetch failed: connect ECONNREFUSED 76.76.21.21:443"],
    [
      "the provider-contract deadline",
      "Vercel Sandbox validate exceeded its 15000ms provider-contract deadline (semantic owner: bounded provider remote operations).",
    ],
  ])(
    "answers 400 with a fixed code when the Vercel check couldn't finish (%s), without saving",
    async (_case, detail) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      onTestFinished(() => warn.mockRestore());
      mocked.validateVercelSandboxCredentials.mockResolvedValueOnce({ error: detail, ok: false });

      const response = await PUT(
        jsonRequest("vercel", "PUT", connection.credentials),
        context("vercel"),
      );

      expect(response.status).toBe(400);
      // The detail can hold provider output: it goes to the log, never the response.
      await expect(response.json()).resolves.toEqual({
        error: "Vercel connection check could not finish.",
      });
      expect(warn).toHaveBeenCalledWith(
        "[sandbox-connection] Vercel credential check could not finish",
        { error: detail, workspaceId },
      );
      expect(mocked.saveVercelSandboxConnection).not.toHaveBeenCalled();
      expect(releaseMutationLock).toHaveBeenCalledOnce();
    },
  );

  it("validates and saves a Vercel connection under the provider-neutral lock", async () => {
    const admin = adminMock();
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);

    const response = await PUT(
      jsonRequest("vercel", "PUT", connection.credentials),
      context("vercel"),
    );

    await expect(response.json()).resolves.toEqual({
      connection: vercelPreview,
      settings: adoptedSettings,
    });
    expect(response.status).toBe(200);
    expect(mocked.adoptSandboxProviderIfNoDefault).toHaveBeenCalledWith({
      admin,
      memberId,
      provider: "vercel",
      workspaceId,
    });
    expect(mocked.acquireSandboxConnectionMutationLock).toHaveBeenCalledWith(
      admin,
      workspaceId,
      "vercel",
    );
    expect(mocked.validateVercelSandboxCredentials).toHaveBeenCalledWith(connection.credentials);
    expect(mocked.saveVercelSandboxConnection).toHaveBeenCalledWith({
      admin,
      credentials: connection.credentials,
      createdByMemberId: memberId,
      projectName: vercelPreview.projectName,
      workspaceId,
    });
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it("cleans previous Vercel project sandboxes before rotating a connection", async () => {
    const admin = adminMock({
      sandboxRunRows: [
        {
          attempt_count: null,
          sandbox_id: "old-terminal",
          status: "error",
          workspace_id: workspaceId,
        },
      ],
    });
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.listRunningSandboxes.mockResolvedValueOnce([
      { createdAt: Date.now() - 60_000, id: "old-terminal", status: "running" },
    ]);
    const nextCredentials = { projectId: "project-2", teamId: "team-2", token: "next-secret" };

    const response = await PUT(jsonRequest("vercel", "PUT", nextCredentials), context("vercel"));

    expect(response.status).toBe(200);
    expect(mocked.stopSandboxById).toHaveBeenCalledWith("old-terminal", {
      connection,
      throwOnError: true,
    });
    expect(mocked.stopSandboxById.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.saveVercelSandboxConnection.mock.invocationCallOrder[0]!,
    );
    expect(mocked.saveVercelSandboxConnection).toHaveBeenCalledWith(
      expect.objectContaining({ credentials: nextCredentials }),
    );
  });

  it("replaces a revoked token using validated same-project credentials for cleanup", async () => {
    const nextCredentials = { ...connection.credentials, token: "replacement-token" };
    mocked.listRunningSandboxes.mockImplementation(async ({ connection: cleanup }) => {
      if (cleanup.credentials.token === connection.credentials.token) {
        throw new Error("Old token is not authorized");
      }
      return [];
    });

    const response = await PUT(jsonRequest("vercel", "PUT", nextCredentials), context("vercel"));

    expect(response.status).toBe(200);
    expect(mocked.confirmConnectionSandboxCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        connection: { ...connection, credentials: nextCredentials },
        workspaceId,
      }),
    );
    expect(mocked.saveVercelSandboxConnection).toHaveBeenCalledWith(
      expect.objectContaining({ credentials: nextCredentials }),
    );
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it.each(["projectId", "teamId"] as const)(
    "keeps the previous cleanup credentials when %s changes",
    async (field) => {
      const nextCredentials = { ...connection.credentials, [field]: "different", token: "next" };
      const response = await PUT(jsonRequest("vercel", "PUT", nextCredentials), context("vercel"));

      expect(response.status).toBe(200);
      expect(mocked.confirmConnectionSandboxCleanup).toHaveBeenCalledWith(
        expect.objectContaining({ connection }),
      );
    },
  );

  it("keeps the old Vercel connection when rotation cleanup fails", async () => {
    mocked.listRunningSandboxes.mockRejectedValueOnce(new Error("old Vercel list failed"));

    await expect(
      PUT(jsonRequest("vercel", "PUT", connection.credentials), context("vercel")),
    ).rejects.toThrow("old Vercel list failed");

    expect(mocked.saveVercelSandboxConnection).not.toHaveBeenCalled();
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it.each(["runs", "capability checks"])("blocks Vercel updates while %s are active", async () => {
    mocked.acquireSandboxConnectionMutationLock.mockRejectedValueOnce(
      new SandboxConnectionActiveWorkError(),
    );

    const response = await PUT(
      jsonRequest("vercel", "PUT", connection.credentials),
      context("vercel"),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Cannot change this sandbox connection while related Wallie work is active.",
    });
    expect(mocked.validateVercelSandboxCredentials).not.toHaveBeenCalled();
    expect(mocked.saveVercelSandboxConnection).not.toHaveBeenCalled();
  });

  it("blocks Vercel updates while another connection mutation holds the lock", async () => {
    mocked.acquireSandboxConnectionMutationLock.mockRejectedValueOnce(
      new SandboxConnectionMutationInProgressError(),
    );

    const response = await PUT(
      jsonRequest("vercel", "PUT", connection.credentials),
      context("vercel"),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Sandbox connection update is already in progress. Try again shortly.",
    });
    expect(mocked.validateVercelSandboxCredentials).not.toHaveBeenCalled();
  });

  it.each(["runs", "capability checks", "jobs"])(
    "blocks Vercel disconnect while %s are active",
    async () => {
      mocked.acquireSandboxConnectionMutationLock.mockRejectedValueOnce(
        new SandboxConnectionActiveWorkError(),
      );

      const response = await DELETE(new Request("http://localhost"), context("vercel"));

      expect(response.status).toBe(409);
      expect(mocked.loadWorkspaceSandboxConnection).not.toHaveBeenCalled();
    },
  );

  it("blocks disconnect while Vercel is the active provider", async () => {
    mocked.loadWorkspaceSandboxSettings.mockResolvedValueOnce({
      activeProvider: "vercel",
      revision: 2,
      updatedAt: null,
    });

    const response = await DELETE(new Request("http://localhost"), context("vercel"));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Switch to another sandbox provider before disconnecting Vercel Sandbox.",
    });
    expect(mocked.loadWorkspaceSandboxConnection).not.toHaveBeenCalled();
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it("stops owned project sandboxes before disconnecting Vercel", async () => {
    const admin = adminMock({
      sandboxRunRows: [
        {
          attempt_count: null,
          sandbox_id: "sandbox-1",
          status: "error",
          workspace_id: workspaceId,
        },
      ],
    });
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.listRunningSandboxes.mockResolvedValueOnce([
      { createdAt: Date.now() - 60_000, id: "sandbox-1", status: "running" },
    ]);

    const response = await DELETE(new Request("http://localhost"), context("vercel"));

    await expect(response.json()).resolves.toEqual({ connection: null });
    expect(response.status).toBe(200);
    expect(mocked.stopSandboxById).toHaveBeenCalledWith("sandbox-1", {
      connection,
      throwOnError: true,
    });
    expect(admin.deletedTables).toEqual(["workspace_vercel_sandbox_connections"]);
    expect(admin.deletedWorkspaceIds).toEqual([workspaceId]);
    expect(mocked.confirmConnectionSandboxCleanup).toHaveBeenCalledWith({
      admin,
      connection,
      workspaceId,
    });
    expect(mocked.stopSandboxById.mock.invocationCallOrder[0]).toBeLessThan(
      admin.from.mock.invocationCallOrder.at(-1)!,
    );
  });

  it("retains credentials when a shared-project sandbox still has an active owner", async () => {
    const admin = adminMock({
      jobRows: [{ id: "job-post-run", attempt_count: 1, status: "running" }],
      sandboxCheckRows: [
        { sandbox_id: "capability-terminal", status: "error", workspace_id: workspaceId },
        { sandbox_id: "capability-running", status: "running", workspace_id: workspaceId },
        {
          checked_at: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
          sandbox_id: "capability-stale",
          status: "running",
          workspace_id: workspaceId,
        },
      ],
      sandboxRunRows: [
        {
          agent_job_id: "job-terminal",
          attempt_count: null,
          sandbox_id: "owned-terminal",
          status: "error",
          workspace_id: workspaceId,
        },
        {
          agent_job_id: "job-finished-here-active-elsewhere",
          attempt_count: null,
          sandbox_id: "owned-but-active-elsewhere",
          status: "error",
          workspace_id: workspaceId,
        },
        {
          agent_job_id: "job-active-elsewhere",
          attempt_count: null,
          sandbox_id: "owned-but-active-elsewhere",
          status: "running",
          workspace_id: "33333333-3333-4333-8333-333333333333",
        },
        {
          agent_job_id: "job-other-active",
          attempt_count: null,
          sandbox_id: "other-active",
          status: "running",
          workspace_id: "33333333-3333-4333-8333-333333333333",
        },
        {
          agent_job_id: "job-post-run",
          attempt_count: 1,
          sandbox_id: "other-post-run",
          status: "success",
          workspace_id: "33333333-3333-4333-8333-333333333333",
        },
      ],
    });
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.listRunningSandboxes.mockResolvedValueOnce(
      [
        "owned-terminal",
        "owned-but-active-elsewhere",
        "other-post-run",
        "capability-terminal",
        "capability-running",
        "capability-stale",
        "other-active",
        "unknown",
      ].map((id) => ({ createdAt: Date.now() - 60_000, id, status: "running" })),
    );

    const response = await DELETE(new Request("http://localhost"), context("vercel"));

    expect(response.status).toBe(409);
    expect(mocked.stopSandboxById).not.toHaveBeenCalled();
    expect(mocked.confirmConnectionSandboxCleanup).not.toHaveBeenCalled();
    expect(admin.deletedTables).toEqual([]);
  });

  it.each(["running", "success"] as const)(
    "retains credentials when a published run's %s job still owns PR work",
    async (status) => {
      const admin = adminMock({
        jobRows: [{ id: "job-post-run", attempt_count: 2, status }],
        heartbeats: [
          { active_job_ids: ["job-post-run"], last_heartbeat_at: new Date().toISOString() },
        ],
        sandboxRunRows: [
          { attempt_count: null, sandbox_id: "orphan", status: "error", workspace_id: workspaceId },
          {
            agent_job_id: "job-post-run",
            attempt_count: 2,
            sandbox_id: "published",
            status: "success",
            workspace_id: workspaceId,
          },
        ],
      });
      mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
      mocked.listRunningSandboxes.mockResolvedValueOnce([
        { id: "orphan", status: "running", createdAt: 0 },
        { id: "published", status: "running", createdAt: 0 },
      ]);

      const response = await DELETE(new Request("http://localhost"), context("vercel"));

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "Cannot change this sandbox connection while related Wallie work is active.",
      });
      expect(mocked.stopSandboxById).not.toHaveBeenCalled();
      expect(admin.deletedTables).toEqual([]);
      expect(releaseMutationLock).toHaveBeenCalledOnce();
    },
  );

  it("keeps the Vercel connection row when disconnect cleanup fails", async () => {
    const admin = adminMock();
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.listRunningSandboxes.mockRejectedValueOnce(new Error("Vercel list failed"));

    await expect(DELETE(new Request("http://localhost"), context("vercel"))).rejects.toThrow(
      "Vercel list failed",
    );

    expect(admin.deletedTables).toEqual([]);
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it("retains credentials if verified cleanup cannot be recorded before disconnect", async () => {
    const admin = adminMock();
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.confirmConnectionSandboxCleanup.mockRejectedValueOnce(new Error("Receipt unavailable"));
    await expect(DELETE(new Request("http://localhost"), context("vercel"))).rejects.toThrow(
      "Receipt unavailable",
    );
    expect(admin.deletedTables).toEqual([]);
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it("answers an E2B validation timeout with a fixed code and logs the detail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    mocked.validateE2BSandboxCredentials.mockResolvedValueOnce({
      error:
        "E2B validate exceeded its 15000ms provider-contract deadline (semantic owner: bounded provider remote operations).",
      ok: false,
    });

    const response = await PUT(jsonRequest("e2b", "PUT", { apiKey: "e2b-secret" }), context("e2b"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "E2B connection check could not finish.",
    });
    expect(warn).toHaveBeenCalledWith(
      "[sandbox-connection] E2B credential check could not finish",
      { error: expect.stringContaining("exceeded its 15000ms"), workspaceId },
    );
    expect(mocked.stopWorkspaceOwnedSandboxes).not.toHaveBeenCalled();
  });

  it("saves an E2B connection with its optional template", async () => {
    const admin = adminMock();
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.loadWorkspaceSandboxConnection.mockResolvedValueOnce(null);
    const preview = {
      apiKeyPreview: "e2b_…cret",
      connectionRevision: "revision-e2b",
      lastValidatedAt: "2026-07-22T00:00:00.000Z",
      lastValidationError: null,
      status: "connected",
      template: "wallie-8gb",
      updatedAt: "2026-07-22T00:00:00.000Z",
      workspaceId,
    };
    mocked.saveE2BSandboxConnection.mockResolvedValueOnce(preview);

    const response = await PUT(
      jsonRequest("e2b", "PUT", { apiKey: "e2b-secret", template: " wallie-8gb " }),
      context("e2b"),
    );

    await expect(response.json()).resolves.toEqual({
      connection: preview,
      settings: adoptedSettings,
    });
    expect(mocked.adoptSandboxProviderIfNoDefault).toHaveBeenCalledWith({
      admin,
      memberId,
      provider: "e2b",
      workspaceId,
    });
    expect(response.status).toBe(200);
    expect(mocked.validateE2BSandboxCredentials).toHaveBeenCalledWith({
      apiKey: "e2b-secret",
      template: "wallie-8gb",
    });
    expect(mocked.saveE2BSandboxConnection).toHaveBeenCalledWith({
      admin,
      apiKey: "e2b-secret",
      createdByMemberId: memberId,
      template: "wallie-8gb",
      workspaceId,
    });
    expect(releaseMutationLock).toHaveBeenCalledOnce();
  });

  it.each(["two words", "-leading-dash", "name;rm", "x".repeat(129)])(
    "rejects the malformed E2B template %j without saving",
    async (template) => {
      const response = await PUT(
        jsonRequest("e2b", "PUT", { apiKey: "e2b-secret", template }),
        context("e2b"),
      );

      expect(response.status).toBe(400);
      expect(mocked.validateE2BSandboxCredentials).not.toHaveBeenCalled();
      expect(mocked.saveE2BSandboxConnection).not.toHaveBeenCalled();
      expect(releaseMutationLock).toHaveBeenCalledOnce();
    },
  );

  it("allows replacing a Daytona connection rejected by the current URL policy", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocked.loadWorkspaceSandboxConnection.mockRejectedValueOnce(
      new SandboxConnectionInvalidError(
        "daytona",
        "Daytona API URL is not allowed by this Wallie deployment.",
      ),
    );

    const response = await PUT(
      jsonRequest("daytona", "PUT", {
        apiKey: "daytona-secret",
        apiUrl: "https://app.daytona.io/api",
      }),
      context("daytona"),
    );

    expect(response.status).toBe(200);
    expect(mocked.stopWorkspaceOwnedSandboxes).not.toHaveBeenCalled();
    expect(mocked.saveDaytonaSandboxConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: "https://app.daytona.io/api",
        workspaceId,
      }),
    );
    expect(warning).toHaveBeenCalledWith(
      "[sandbox-connection] skipping cleanup for policy-rejected Daytona endpoint",
      expect.objectContaining({ workspaceId }),
    );
    warning.mockRestore();
  });

  it("allows deleting an inactive Daytona connection rejected by URL policy", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const admin = adminMock();
    mocked.createSupabaseAdminClient.mockReturnValueOnce(admin);
    mocked.loadWorkspaceSandboxConnection.mockRejectedValueOnce(
      new SandboxConnectionInvalidError(
        "daytona",
        "Daytona API URL is not allowed by this Wallie deployment.",
      ),
    );

    const response = await DELETE(new Request("http://localhost"), context("daytona"));

    expect(response.status).toBe(200);
    expect(mocked.stopWorkspaceOwnedSandboxes).not.toHaveBeenCalled();
    expect(admin.deletedTables).toEqual(["workspace_daytona_sandbox_connections"]);
    expect(warning).toHaveBeenCalled();
    warning.mockRestore();
  });
});
