import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData } from "@/features/onboarding/fixtures";

const mocked = vi.hoisted(() => ({
  OnboardingPageClient: vi.fn(() => null),
  loadAuthenticatedWorkspaceContext: vi.fn(),
  loadWorkspaceOnboardingDataForContext: vi.fn(),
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

vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: mocked.loadAuthenticatedWorkspaceContext,
}));

vi.mock("@/features/onboarding/data", () => ({
  loadWorkspaceOnboardingDataForContext: mocked.loadWorkspaceOnboardingDataForContext,
}));

vi.mock("@/features/onboarding/onboarding-page-client", () => ({
  OnboardingPageClient: mocked.OnboardingPageClient,
}));

import WorkspaceOnboardingPage from "./page";

const data = onboardingData({ canManage: false });

describe("workspace onboarding page", () => {
  it("renders member-accessible onboarding data without the app shell", async () => {
    const authenticatedContext = {
      user: { id: "owner-1" },
      workspace: { id: "workspace-1", name: "Northwind", slug: "northwind" },
    };
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue(authenticatedContext);
    mocked.loadWorkspaceOnboardingDataForContext.mockResolvedValue({
      data,
      ok: true,
    });

    const element = (await WorkspaceOnboardingPage({
      params: Promise.resolve({ workspaceSlug: "northwind" }),
    })) as ReactElement<{ githubLinkExisting: unknown; initialData: WorkspaceOnboardingData }>;

    expect(element.type).toBe(mocked.OnboardingPageClient);
    expect(element.props.initialData).toBe(data);
    // The server decides whether to offer "Link it"; its markup never enters the client bundle.
    expect(element.props).toMatchObject({
      githubLinkExisting: {
        props: {
          canManage: false,
          github: data.github,
          source: "onboarding",
          workspaceId: "workspace-1",
        },
      },
    });
    expect(element.key).toBe("owner-1:workspace-1");
    expect(mocked.loadWorkspaceOnboardingDataForContext).toHaveBeenCalledWith(authenticatedContext);
  });

  it("redirects when onboarding data reports an unauthenticated request", async () => {
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      workspace: { id: "workspace-2", name: "Southwind", slug: "southwind" },
    });
    mocked.loadWorkspaceOnboardingDataForContext.mockResolvedValue({
      error: "Sign in before managing workspace settings.",
      ok: false,
      status: 401,
    });

    await expect(
      WorkspaceOnboardingPage({
        params: Promise.resolve({ workspaceSlug: "southwind" }),
      }),
    ).rejects.toThrow("redirect:/login?next=%2Fw%2Fsouthwind%2Fonboarding");
  });

  it("returns not found when onboarding data cannot load for the workspace", async () => {
    mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
      workspace: { id: "workspace-3", name: "Eastwind", slug: "eastwind" },
    });
    mocked.loadWorkspaceOnboardingDataForContext.mockResolvedValue({
      error: "Workspace not found.",
      ok: false,
      status: 404,
    });

    await expect(
      WorkspaceOnboardingPage({
        params: Promise.resolve({ workspaceSlug: "eastwind" }),
      }),
    ).rejects.toThrow("not-found");
  });
});
