// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitHubInstallationSummary } from "@/features/github/contracts";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData, repository } from "@/features/onboarding/fixtures";
import RepositoryAnalysisStep from "@/features/onboarding/steps/repository-step";
import { REPOSITORY_RETURN_REFRESH_DELAY_MS } from "@/features/onboarding/steps/repository-zero-state";
import type { FlashMessage } from "@/features/settings/settings-types";

const fetchMock = vi.fn<typeof fetch>();
const onSelectStep = vi.fn();
const onMessage = vi.fn<(message: FlashMessage | null) => void>();

const installation: GitHubInstallationSummary = {
  appId: 1,
  id: "installation-row",
  installationId: 42,
  installationUrl: "https://github.com/organizations/acme/settings/installations/42",
  permissions: {},
  suspended: false,
  targetName: "acme",
  targetType: "Organization",
  updatedAt: "2026-09-06T19:15:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stepData({
  canManage = true,
  withInstallation,
}: {
  canManage?: boolean;
  withInstallation: boolean;
}) {
  const data = onboardingData({
    canManage,
    onboarding: { completedSteps: [], currentStep: "repository" },
  });
  data.github.installation = withInstallation ? installation : null;
  return data;
}

function Harness({ initialData }: { initialData: WorkspaceOnboardingData }) {
  const [data, setData] = useState(initialData);
  return (
    <RepositoryAnalysisStep
      data={data}
      isSaving={false}
      onCompleteStep={vi.fn()}
      onDataChange={(update) =>
        setData((current) => (typeof update === "function" ? update(current) : update))
      }
      onPipelineCompleted={vi.fn()}
      onRefresh={vi.fn()}
      onRepositoryOnboardingChange={vi.fn()}
      onRepositorySetupMessage={onMessage}
      onRuntimeStateChange={vi.fn()}
      onSelectGithubRepository={vi.fn()}
      onSelectStep={onSelectStep}
    />
  );
}

function syncResponse(repositories: ReturnType<typeof repository>[]) {
  return Response.json({
    installation,
    repositories: repositories.map((repo) => {
      const summary: Partial<typeof repo> = { ...repo };
      delete summary.onboarding;
      delete summary.profile;
      return summary;
    }),
  });
}

function returnToTab() {
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
}

describe("Repository step without repositories", () => {
  it("sends a workspace without GitHub to the GitHub step with one action", () => {
    render(<Harness initialData={stepData({ withInstallation: false })} />);

    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Connect GitHub"]);
    expect(screen.queryByRole("link")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub" }));
    expect(onSelectStep).toHaveBeenCalledWith("github");
  });

  it("does not re-sync on tab return before GitHub is connected", () => {
    vi.useFakeTimers();
    render(<Harness initialData={stepData({ withInstallation: false })} />);

    returnToTab();
    vi.advanceTimersByTime(REPOSITORY_RETURN_REFRESH_DELAY_MS * 2);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("links to the installation's GitHub configure page", () => {
    render(<Harness initialData={stepData({ withInstallation: true })} />);

    const link = screen.getByRole("link", {
      name: /^Choose repositories on GitHub\s*\(opens in a new tab\)$/,
    });
    expect(link).toHaveAttribute("href", installation.installationUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.queryByRole("button", { name: /Go to GitHub setup/ })).toBeNull();
    expect(screen.getByText(/can’t see any repositories yet/)).toHaveTextContent("acme");
  });

  it("re-syncs repositories on Refresh and shows them", async () => {
    fetchMock.mockResolvedValueOnce(syncResponse([repository("maple-docs")]));
    render(<Harness initialData={stepData({ withInstallation: true })} />);

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Refresh repositories" })),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/github/refresh-repositories");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ workspaceId: "workspace-1" });
    expect(screen.getByRole("list", { name: "Available repositories" })).toHaveTextContent(
      "acme/maple-docs",
    );
    expect(onMessage).toHaveBeenCalledWith({ kind: "success", text: "Repositories refreshed." });
  });

  it("says so when a manual refresh still finds nothing", async () => {
    fetchMock.mockResolvedValueOnce(syncResponse([]));
    render(<Harness initialData={stepData({ withInstallation: true })} />);

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Refresh repositories" })),
    );

    expect(onMessage).toHaveBeenCalledWith({
      kind: "success",
      text: "Refreshed. GitHub still shows no repositories for this installation.",
    });
    expect(screen.getByRole("button", { name: "Refresh repositories" })).toBeEnabled();
  });

  it("re-syncs once, debounced, when the person returns to the tab", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(syncResponse([repository("maple-docs")]));
    render(<Harness initialData={stepData({ withInstallation: true })} />);

    returnToTab();
    returnToTab();
    vi.advanceTimersByTime(REPOSITORY_RETURN_REFRESH_DELAY_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("list", { name: "Available repositories" })).toHaveTextContent(
      "acme/maple-docs",
    );

    // Once repositories are listed, returning to the tab no longer re-syncs.
    returnToTab();
    await act(async () => {
      vi.advanceTimersByTime(REPOSITORY_RETURN_REFRESH_DELAY_MS * 2);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ignores focus while the tab is hidden", () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    render(<Harness initialData={stepData({ withInstallation: true })} />);

    returnToTab();
    vi.advanceTimersByTime(REPOSITORY_RETURN_REFRESH_DELAY_MS * 2);

    expect(fetchMock).not.toHaveBeenCalled();
    visibility.mockRestore();
  });

  it("keeps a failed or empty refresh on tab return quiet", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: "Boom" }, { status: 502 }))
      .mockResolvedValueOnce(syncResponse([]));
    render(<Harness initialData={stepData({ withInstallation: true })} />);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      returnToTab();
      await act(async () => {
        vi.advanceTimersByTime(REPOSITORY_RETURN_REFRESH_DELAY_MS);
      });
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("does not re-sync for someone who can't manage GitHub", () => {
    vi.useFakeTimers();
    render(<Harness initialData={stepData({ canManage: false, withInstallation: true })} />);

    returnToTab();
    vi.advanceTimersByTime(REPOSITORY_RETURN_REFRESH_DELAY_MS * 2);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Refresh repositories" })).toBeDisabled();
  });
});
