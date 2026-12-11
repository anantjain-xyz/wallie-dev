import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  markRepositoryOnboardingReady: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  startRepositoryOnboarding: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

vi.mock("@/lib/repo-onboarding/server", () => ({
  markRepositoryOnboardingReady: mocked.markRepositoryOnboardingReady,
  startRepositoryOnboarding: mocked.startRepositoryOnboarding,
}));

import { WorkspaceDeletingError } from "@/lib/workspaces/resource-operations";
import { REPOSITORY_SETUP_PR_RESULT_HEADER } from "@/lib/repo-onboarding/contracts";
import * as repositoryOnboardingRoute from "./route";
import { PATCH, POST } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const REPOSITORY_ID = "11111111-1111-4111-8111-111111111111";

const onboarding = {
  conflictReport: [],
  githubRepositoryId: REPOSITORY_ID,
  installedSkillHash: null,
  installedSkillVersion: null,
  lastError: null,
  setupBranchName: "wallie/setup-app",
  setupPrNumber: 12,
  setupPrUrl: "https://github.com/acme/app/pull/12",
  status: "pr_open",
  updatedAt: "2026-05-15T00:00:00.000Z",
};

function routeContext() {
  return {
    params: Promise.resolve({ repositoryId: REPOSITORY_ID, workspaceId: WORKSPACE_ID }),
  };
}

function grantAccess() {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: "member-1", is_active: true, kind: "human", role: "owner" },
      supabase: {},
      user: { id: "user-1" },
      workspace: { id: WORKSPACE_ID, name: "Wallie", slug: "wallie" },
    },
    ok: true,
  });
}

describe("repository onboarding route", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("exposes only mutation handlers", () => {
    expect(Object.keys(repositoryOnboardingRoute).sort()).toEqual(["PATCH", "POST"]);
  });

  it("starts onboarding for the repository", async () => {
    grantAccess();
    const admin = {};
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.startRepositoryOnboarding.mockResolvedValue({ onboarding });

    const response = await POST(
      new Request("http://localhost", { method: "POST" }),
      routeContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ onboarding });
    expect(mocked.startRepositoryOnboarding).toHaveBeenCalledWith({
      admin,
      repositoryId: REPOSITORY_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  it.each(["created", "existing"] as const)(
    "reports the %s pull request without changing the response body or status",
    async (pullRequestResult) => {
      grantAccess();
      mocked.createSupabaseAdminClient.mockReturnValue({});
      mocked.startRepositoryOnboarding.mockResolvedValue({ onboarding, pullRequestResult });
      const response = await POST(
        new Request("http://localhost", { method: "POST" }),
        routeContext(),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get(REPOSITORY_SETUP_PR_RESULT_HEADER)).toBe(pullRequestResult);
      await expect(response.json()).resolves.toEqual({ onboarding });
    },
  );

  it("returns a conflict when deletion starts after authorization succeeds", async () => {
    grantAccess();
    const admin = {};
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.startRepositoryOnboarding.mockRejectedValueOnce(new WorkspaceDeletingError());

    const response = await POST(
      new Request("http://localhost", { method: "POST" }),
      routeContext(),
    );

    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(WORKSPACE_ID, {
      requireManager: true,
    });
    expect(mocked.startRepositoryOnboarding).toHaveBeenCalledWith({
      admin,
      repositoryId: REPOSITORY_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "Workspace deletion is in progress." });
  });

  it("does not classify unexpected onboarding failures as deletion conflicts", async () => {
    grantAccess();
    mocked.createSupabaseAdminClient.mockReturnValue({});
    const failure = new Error("GitHub unavailable");
    mocked.startRepositoryOnboarding.mockRejectedValueOnce(failure);

    await expect(
      POST(new Request("http://localhost", { method: "POST" }), routeContext()),
    ).rejects.toBe(failure);
  });

  it("marks repository onboarding ready manually", async () => {
    grantAccess();
    const admin = {};
    const readyOnboarding = {
      ...onboarding,
      setupBranchName: null,
      setupPrNumber: null,
      setupPrUrl: null,
      status: "ready",
    };
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.markRepositoryOnboardingReady.mockResolvedValue({ onboarding: readyOnboarding });

    const response = await PATCH(
      new Request("http://localhost", {
        body: JSON.stringify({ action: "mark_ready" }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
      routeContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ onboarding: readyOnboarding });
    expect(mocked.markRepositoryOnboardingReady).toHaveBeenCalledWith({
      admin,
      repositoryId: REPOSITORY_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("returns a conflict when deletion starts before manual ready completes", async () => {
    grantAccess();
    const admin = {};
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.markRepositoryOnboardingReady.mockRejectedValueOnce(new WorkspaceDeletingError());

    const response = await PATCH(
      new Request("http://localhost", {
        body: JSON.stringify({ action: "mark_ready" }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
      routeContext(),
    );

    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(WORKSPACE_ID, {
      requireManager: true,
    });
    expect(mocked.markRepositoryOnboardingReady).toHaveBeenCalledWith({
      admin,
      repositoryId: REPOSITORY_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "Workspace deletion is in progress." });
  });

  it.each([
    ["Repository not found.", 404],
    ["Wallie setup is unavailable for archived repositories.", 400],
    ["GitHub installation not found for repository.", 409],
  ])("maps %s manual ready domain errors to client responses", async (message, status) => {
    grantAccess();
    mocked.createSupabaseAdminClient.mockReturnValue({});
    mocked.markRepositoryOnboardingReady.mockRejectedValue(new Error(message));

    const response = await PATCH(
      new Request("http://localhost", {
        body: JSON.stringify({ action: "mark_ready" }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
      routeContext(),
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: message });
  });

  it("rejects unknown manual onboarding actions", async () => {
    grantAccess();

    const response = await PATCH(
      new Request("http://localhost", {
        body: JSON.stringify({ action: "skip" }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
      routeContext(),
    );

    expect(response.status).toBe(400);
    expect(mocked.markRepositoryOnboardingReady).not.toHaveBeenCalled();
  });
});
