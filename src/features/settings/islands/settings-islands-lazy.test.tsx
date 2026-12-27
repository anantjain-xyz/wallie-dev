// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/settings/islands/integration-islands", () => ({
  GithubIntegrationIsland: ({ workspaceId }: { workspaceId: string }) => (
    <p>GitHub island {workspaceId}</p>
  ),
  LinearIntegrationIsland: () => <p>Linear island</p>,
  RepositoryIntegrationIsland: () => <p>Repository island</p>,
  RuntimeIntegrationIsland: () => <p>Runtime island</p>,
  VercelIntegrationIsland: () => <p>Sandbox island</p>,
  WorkspaceSecretsIntegrationIsland: () => <p>Workspace secrets island</p>,
}));
vi.mock("@/features/settings/islands/setup-usage-islands", () => ({
  VerifySetupIsland: () => <p>Verify setup island</p>,
}));
vi.mock("@/features/settings/maintenance-panel", () => ({
  MaintenancePanel: () => <p>Maintenance island</p>,
}));
vi.mock("@/features/settings/run-exports-controls", () => ({
  RunExportsControls: () => <p>Run exports island</p>,
}));

import * as lazyIslands from "@/features/settings/islands/settings-islands-lazy";

const expected: Record<keyof typeof lazyIslands, string> = {
  GithubIntegrationIsland: "GitHub island workspace-1",
  LinearIntegrationIsland: "Linear island",
  MaintenanceIsland: "Maintenance island",
  RepositoryIntegrationIsland: "Repository island",
  RunExportsIsland: "Run exports island",
  RuntimeIntegrationIsland: "Runtime island",
  VercelIntegrationIsland: "Sandbox island",
  VerifySetupIsland: "Verify setup island",
  WorkspaceSecretsIntegrationIsland: "Workspace secrets island",
};

describe("lazy settings islands", () => {
  it.each(Object.entries(expected))(
    "%s loads its island and passes its props",
    async (name, text) => {
      const Island = lazyIslands[name as keyof typeof lazyIslands] as ComponentType<{
        workspaceId: string;
      }>;
      render(<Island workspaceId="workspace-1" />);
      expect(await screen.findByText(text)).toBeTruthy();
    },
  );
});
