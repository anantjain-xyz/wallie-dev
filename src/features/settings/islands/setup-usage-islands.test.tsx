// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import {
  MaintenanceIsland,
  VerifySetupIsland,
} from "@/features/settings/islands/setup-usage-islands";
import {
  dispatchSettingsDataChanged,
  latestSettingsDataChange,
  registerSettingsDataReplayConsumer,
  replaySettingsDataChanges,
} from "@/features/settings/settings-island-events";
import type { MaintenanceTickResponse } from "@/lib/maintenance/contracts";

vi.mock("@/features/settings/verify-setup-section", () => ({
  VerifySetupSection: ({ data }: { data: SettingsPageData }) => (
    <output>
      {data.setupHealth.githubInstallation.connected ? "GitHub connected" : "GitHub blocked"}
    </output>
  ),
}));

const maintenanceResult: MaintenanceTickResponse = {
  githubVerification: { checked: 0, refreshed: 0, failed: 0 },
  cleanup: {
    retriedJobIds: [],
    stalledRunIds: [],
    stoppedSandboxIds: [],
    terminalErroredJobIds: [],
  },
  reconciliation: {
    canceled: 0,
    checked: 0,
    rateLimited: false,
  },
};

describe("MaintenanceIsland", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the maintenance result separated from the usage summary", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(maintenanceResult)));

    render(<MaintenanceIsland canManage workspaceId="workspace-1" workspaceName="Acme Lab" />);

    expect(screen.getByText("Acme Lab")).toBeInTheDocument();
    expect(screen.getByText(/stop their sandboxes, and archive sessions/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Run maintenance" }));

    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent("Maintenance finished.");
    expect(screen.queryByText("Processing")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Maintenance" })).not.toBeInTheDocument();
    expect(document.getElementById("maintenance")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run maintenance" })).toBeEnabled(),
    );
  });

  it("reports known counts alongside failures, throttling, and bounded results", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...maintenanceResult,
          cleanup: null,
          reconciliation: { checked: 4, canceled: 2, rateLimited: true },
          githubVerification: { checked: 3, refreshed: 1, failed: 1, limited: true },
        }),
      ),
    );
    render(<MaintenanceIsland canManage workspaceId="workspace-1" workspaceName="Acme Lab" />);

    fireEvent.click(screen.getByRole("button", { name: "Run maintenance" }));

    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent("Maintenance finished with incomplete checks.");
    expect(result).toHaveTextContent("Stalled-job recovery did not finish.");
    expect(result).toHaveTextContent("Linear paused checks because of its rate limit.");
    expect(result).toHaveTextContent("GitHub verification failed for 1 pull request.");
    expect(result).toHaveTextContent("Some GitHub checks could not be saved.");
    expect(result).toHaveTextContent("GitHub reached its per-run limit.");
    expect(screen.queryByText("Jobs queued for retry")).not.toBeInTheDocument();
    const archiveCell = screen.getByText("Linear-linked sessions archived").parentElement!;
    expect(within(archiveCell).getByText("2")).toBeInTheDocument();
  });

  it("shows completed GitHub refreshes even when the batch did not finish", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...maintenanceResult,
          githubVerification: { checked: 1, refreshed: 1, failed: 0, incomplete: true },
        }),
      ),
    );
    render(<MaintenanceIsland canManage workspaceId="workspace-1" workspaceName="Acme Lab" />);

    fireEvent.click(screen.getByRole("button", { name: "Run maintenance" }));

    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent("Maintenance finished with incomplete checks.");
    expect(result).toHaveTextContent("GitHub verification did not finish.");
    const refreshedCell = screen.getByText("GitHub checks refreshed").parentElement!;
    expect(within(refreshedCell).getByText("1")).toBeInTheDocument();
  });

  it("clears the old cards when a rerun starts and does not show them after a failure", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json(maintenanceResult));
    let finish!: (response: Response) => void;
    request.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    );
    vi.stubGlobal("fetch", request);
    render(<MaintenanceIsland canManage workspaceId="workspace-1" workspaceName="Acme Lab" />);

    const run = screen.getByRole("button", { name: "Run maintenance" });
    fireEvent.click(run);
    expect(await screen.findByText("Jobs queued for retry")).toBeInTheDocument();
    fireEvent.click(run);
    expect(run).toHaveTextContent("Running…");
    expect(screen.queryByText("Jobs queued for retry")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    finish(
      Response.json(
        { error: "Rate limit exceeded." },
        { status: 429, headers: { "Retry-After": "17" } },
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many requests. Try again in 17 seconds.",
    );
    expect(screen.queryByText("Jobs queued for retry")).not.toBeInTheDocument();
  });

  it("does not add an empty spacing wrapper for non-managers", () => {
    const { container } = render(
      <MaintenanceIsland canManage={false} workspaceId="workspace-1" workspaceName="Acme Lab" />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe("VerifySetupIsland", () => {
  function verifyData(workspaceId: string) {
    const data = onboardingData({ workspace: { id: workspaceId } });
    data.setupHealth.githubInstallation.connected = false;
    return {
      ...data,
      workspace: { ...data.workspace, avatarPath: null, avatarUrl: null },
    } as SettingsPageData;
  }

  it("applies integration data updates without a page reload", () => {
    render(<VerifySetupIsland initialData={verifyData("workspace-live")} />);

    act(() => {
      dispatchSettingsDataChanged("workspace-live", (current: SettingsPageData) => ({
        ...current,
        setupHealth: {
          ...current.setupHealth,
          githubInstallation: {
            ...current.setupHealth.githubInstallation,
            connected: true,
          },
        },
      }));
    });

    expect(screen.getByText("GitHub connected")).toBeInTheDocument();
  });

  it("replays integration updates that happen before the island mounts", () => {
    dispatchSettingsDataChanged("workspace-late", (current: SettingsPageData) => ({
      ...current,
      setupHealth: {
        ...current.setupHealth,
        githubInstallation: {
          ...current.setupHealth.githubInstallation,
          connected: true,
        },
      },
    }));

    render(<VerifySetupIsland initialData={verifyData("workspace-late")} />);

    expect(screen.getByText("GitHub connected")).toBeInTheDocument();
  });

  it("expires replayed updates after the pending islands consume them", () => {
    const initialData = verifyData("workspace-consumed");
    dispatchSettingsDataChanged("workspace-consumed", (current: SettingsPageData) => ({
      ...current,
      setupHealth: {
        ...current.setupHealth,
        githubInstallation: {
          ...current.setupHealth.githubInstallation,
          connected: true,
        },
      },
    }));

    expect(
      replaySettingsDataChanges(initialData, "repository").setupHealth.githubInstallation.connected,
    ).toBe(true);
    expect(
      replaySettingsDataChanges(initialData, "verify-setup").setupHealth.githubInstallation
        .connected,
    ).toBe(true);

    const unregisterRepository = registerSettingsDataReplayConsumer(
      "workspace-consumed",
      "repository",
      latestSettingsDataChange(),
      vi.fn(),
    );
    const unregisterVerifySetup = registerSettingsDataReplayConsumer(
      "workspace-consumed",
      "verify-setup",
      latestSettingsDataChange(),
      vi.fn(),
    );
    unregisterRepository();
    unregisterVerifySetup();

    expect(
      replaySettingsDataChanges(initialData, "repository").setupHealth.githubInstallation.connected,
    ).toBe(false);
    expect(
      replaySettingsDataChanges(initialData, "verify-setup").setupHealth.githubInstallation
        .connected,
    ).toBe(false);
  });
});
