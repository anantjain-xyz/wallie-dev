import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GitHubInstallSection } from "@/features/settings/github-install-section";
import type { SettingsPageData } from "@/features/settings/data";

const connected: SettingsPageData["github"] = {
  installation: {
    id: "installation-1",
    installationId: 456,
    installationUrl: "https://github.com/settings/installations/456",
    suspended: false,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  },
  missingAppKeys: [],
  missingWebhookKeys: [],
  primaryProfile: null,
  repositories: [],
};

function renderSection(data: SettingsPageData["github"]) {
  return renderToStaticMarkup(
    React.createElement(GitHubInstallSection, {
      canManage: true,
      github: data,
      setFlashMessage: () => undefined,
      workspaceId: "00000000-0000-4000-8000-000000000001",
    }),
  );
}

describe("GitHubInstallSection", () => {
  it("renders the settings install action when GitHub is not connected", () => {
    const markup = renderSection({ ...connected, installation: null });

    expect(markup).toContain("Not connected");
    expect(markup).toContain("Install GitHub App");
  });

  it("renders the connected state with a link to manage it on GitHub", () => {
    const markup = renderSection(connected);

    expect(markup).toContain("Connected");
    expect(markup).toContain("Manage on GitHub");
  });
});
