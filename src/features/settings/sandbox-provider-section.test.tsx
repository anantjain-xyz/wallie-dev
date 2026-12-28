import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";
import type { SandboxProvider } from "@/lib/sandbox";
import type { SandboxConnectionPreviews } from "@/lib/sandbox-connections/contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";

/** What every saved connection holds beside its provider's own fields. */
const saved = {
  connectionRevision: "revision-1",
  lastValidationError: null,
  status: "connected" as const,
  updatedAt: "2026-07-17T12:00:00.000Z",
  workspaceId,
};

/** The section's first markup in a deployment that enables only the default provider. */
function renderConnections(
  activeProvider: SandboxProvider,
  connections: Partial<SandboxConnectionPreviews>,
) {
  return renderToStaticMarkup(
    <SandboxProviderSection
      canManage
      onSettingsChange={vi.fn()}
      setFlashMessage={vi.fn()}
      settings={{
        activeProvider,
        connections: { daytona: null, e2b: null, vercel: null, ...connections },
        enabledProviders: [activeProvider],
        revision: 1,
        updatedAt: null,
      }}
      workspaceId={workspaceId}
    />,
  );
}

describe("SandboxProviderSection", () => {
  it("only exposes providers enabled for the deployment", () => {
    const html = renderConnections("vercel", {});

    expect(html).toContain("Connect Vercel Sandbox");
    // The form itself loads on demand.
    expect(html).toContain("Loading the Vercel form…");
    expect(html).toContain(">Sandbox connections<");
    expect(html).not.toContain("Sandbox provider");
    expect(html).not.toContain("Connect E2B");
    expect(html).not.toContain("Connect Daytona");
  });

  it("labels an error-status connection as saved instead of connected", () => {
    const html = renderConnections("vercel", {
      vercel: {
        ...saved,
        lastValidationError: "Vercel rejected the saved token.",
        projectId: "prj_123",
        projectName: "wallie-sandboxes",
        status: "error",
        teamId: "team_123",
        tokenPreview: "vca_…1234",
      },
    });

    expect(html).toContain("Vercel Sandbox saved");
    expect(html).toContain("Wallie couldn’t validate the saved connection.");
    expect(html).toContain("vca_…1234");
    expect(html).not.toContain("Vercel Sandbox connected");
    expect(html).not.toContain('type="password"');
  });

  it("redacts unmasked short credential previews in the summary", () => {
    const html = renderConnections("e2b", {
      e2b: {
        ...saved,
        apiKeyPreview: "abcd",
        template: null,
      },
    });

    expect(html).toContain("E2B connected");
    expect(html).toContain("••••");
    expect(html).not.toContain("abcd");
    expect(html).not.toContain("Template");
  });

  it("shows the template a saved E2B connection runs from", () => {
    const html = renderConnections("e2b", {
      e2b: {
        ...saved,
        apiKeyPreview: "e2b_…1234",
        template: "wallie-8gb",
      },
    });

    expect(html).toContain("Template");
    expect(html).toContain("wallie-8gb");
  });

  it("redacts short credential previews even when they contain ellipsis characters", () => {
    const html = renderConnections("daytona", {
      daytona: {
        ...saved,
        apiKeyPreview: "a...b",
        apiUrl: "https://app.daytona.io/api",
        target: "us",
      },
    });

    expect(html).toContain("Daytona connected");
    expect(html).toContain("••••");
    expect(html).not.toContain("a...b");
  });
});
