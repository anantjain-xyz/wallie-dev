import { afterEach, describe, expect, it, vi } from "vitest";

import { onboardingData, workspaceSecret } from "@/features/onboarding/fixtures";
import type {
  WorkspaceOnboardingMutationAction,
  WorkspaceOnboardingMutationDelta,
  WorkspaceOnboardingStep,
} from "@/lib/onboarding/contracts";

const mocked = vi.hoisted(() => ({
  loadWorkspaceOnboardingData: vi.fn(),
  updateWorkspaceOnboardingData: vi.fn(),
}));

vi.mock("@/features/onboarding/data", () => ({
  loadWorkspaceOnboardingData: mocked.loadWorkspaceOnboardingData,
  updateWorkspaceOnboardingData: mocked.updateWorkspaceOnboardingData,
}));

import { GET, PATCH } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

const loadedOnboarding = onboardingData({
  linearSecret: workspaceSecret("LINEAR_API_KEY"),
  onboarding: { workspaceId: WORKSPACE_ID },
  workspace: { id: WORKSPACE_ID },
  workspaceMembers: [
    {
      avatarUrl: null,
      email: "owner@example.com",
      fullName: "Owner",
      id: "member-1",
      role: "owner",
    },
  ],
  workspaceSecrets: [workspaceSecret("LINEAR_API_KEY")],
});

const mutationDelta: WorkspaceOnboardingMutationDelta = {
  action: "continue",
  kind: "onboarding-mutation",
  onboarding: {
    completedAt: null,
    completedSteps: ["github", "repository"],
    currentStep: "pipeline",
    selectedGithubRepositoryId: null,
    skippedSteps: [],
    status: "in_progress",
  },
  setupHealth: {},
  step: "repository",
  updatedAt: "2026-05-16T18:01:00.000Z",
};

function routeContext(workspaceId = WORKSPACE_ID) {
  return {
    params: Promise.resolve({ workspaceId }),
  };
}

function patchRequest(
  changes: unknown,
  options: {
    action?: WorkspaceOnboardingMutationAction;
    expectedUpdatedAt?: string;
    step?: WorkspaceOnboardingStep;
  } = {},
) {
  return new Request(`http://localhost/api/workspaces/${WORKSPACE_ID}/onboarding`, {
    body:
      typeof changes === "string"
        ? changes
        : JSON.stringify({
            action: options.action ?? "continue",
            changes,
            expectedUpdatedAt: options.expectedUpdatedAt ?? "2026-05-16T18:00:00.000Z",
            step: options.step ?? "repository",
          }),
    headers: { "content-type": "application/json" },
    method: "PATCH",
  });
}

describe("workspace onboarding route", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns onboarding state and setup health", async () => {
    mocked.loadWorkspaceOnboardingData.mockResolvedValue({ data: loadedOnboarding, ok: true });

    const response = await GET(new Request("http://localhost"), routeContext());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(loadedOnboarding);
    expect(mocked.loadWorkspaceOnboardingData).toHaveBeenCalledWith(WORKSPACE_ID);
  });

  it("rejects malformed workspace ids before loading onboarding state", async () => {
    const response = await GET(new Request("http://localhost"), routeContext("not-a-uuid"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Workspace id is invalid.",
    });
    expect(mocked.loadWorkspaceOnboardingData).not.toHaveBeenCalled();
  });

  it("updates onboarding state with a valid patch", async () => {
    mocked.updateWorkspaceOnboardingData.mockResolvedValue({ data: mutationDelta, ok: true });

    const response = await PATCH(
      patchRequest({
        completedSteps: ["github", "repository"],
        currentStep: "pipeline",
        skippedSteps: [],
        status: "in_progress",
      }),
      routeContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(mutationDelta);
    expect(mocked.updateWorkspaceOnboardingData).toHaveBeenCalledWith(WORKSPACE_ID, {
      action: "continue",
      changes: {
        completedSteps: ["github", "repository"],
        currentStep: "pipeline",
        skippedSteps: [],
        status: "in_progress",
      },
      expectedUpdatedAt: "2026-05-16T18:00:00.000Z",
      step: "repository",
    });
  });

  it("accepts selected repository updates", async () => {
    const repositoryDelta = {
      ...mutationDelta,
      action: "repository-selection" as const,
      step: "repository" as const,
    };
    mocked.updateWorkspaceOnboardingData.mockResolvedValue({ data: repositoryDelta, ok: true });

    const repositoryId = "11111111-1111-4111-8111-111111111111";
    const response = await PATCH(
      patchRequest(
        {
          selectedGithubRepositoryId: repositoryId,
          status: "in_progress",
        },
        { action: "repository-selection", step: "repository" },
      ),
      routeContext(),
    );

    expect(response.status).toBe(200);
    expect(mocked.updateWorkspaceOnboardingData).toHaveBeenCalledWith(WORKSPACE_ID, {
      action: "repository-selection",
      changes: {
        selectedGithubRepositoryId: repositoryId,
        status: "in_progress",
      },
      expectedUpdatedAt: "2026-05-16T18:00:00.000Z",
      step: "repository",
    });
  });

  it("returns the authoritative version and message for stale updates", async () => {
    const conflict = {
      action: "continue" as const,
      authoritative: {
        onboarding: mutationDelta.onboarding,
        setupHealth: {},
        updatedAt: mutationDelta.updatedAt,
      },
      error:
        "Onboarding changed in another session. Latest progress was restored; retry your action.",
      kind: "onboarding-conflict" as const,
      step: "repository" as const,
    };
    mocked.updateWorkspaceOnboardingData.mockResolvedValue({
      conflict,
      error: conflict.error,
      ok: false,
      status: 409,
    });

    const response = await PATCH(patchRequest({ currentStep: "pipeline" }), routeContext());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual(conflict);
  });

  it("rejects malformed workspace ids before updating onboarding state", async () => {
    const response = await PATCH(patchRequest({ status: "dismissed" }), routeContext("not-a-uuid"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Workspace id is invalid.",
      kind: "onboarding-mutation-error",
    });
    expect(mocked.updateWorkspaceOnboardingData).not.toHaveBeenCalled();
  });

  it("rejects updates from non-managers", async () => {
    mocked.updateWorkspaceOnboardingData.mockResolvedValue({
      error: "Workspace admin access is required for this action.",
      ok: false,
      status: 403,
    });

    const response = await PATCH(patchRequest({ status: "dismissed" }), routeContext());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Workspace admin access is required for this action.",
      kind: "onboarding-mutation-error",
    });
  });

  it.each([
    { status: "paused" },
    { currentStep: "billing" },
    { completedSteps: ["github", "billing"] },
    { skippedSteps: ["runtime", "billing"] },
    { selectedGithubRepositoryId: "not-a-uuid" },
  ])("rejects the invalid change %j", async (changes) => {
    const response = await PATCH(patchRequest(changes), routeContext());

    expect(response.status).toBe(400);
    expect(mocked.updateWorkspaceOnboardingData).not.toHaveBeenCalled();
  });
});
