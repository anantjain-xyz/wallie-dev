import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";

describe("SandboxProviderSection", () => {
  it("only exposes providers enabled for the deployment", () => {
    const html = renderToStaticMarkup(
      <SandboxProviderSection
        canManage
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={{
          activeProvider: "vercel",
          connections: { daytona: null, e2b: null, vercel: null },
          enabledProviders: ["vercel"],
          revision: 1,
          updatedAt: null,
        }}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );

    expect(html).toContain("Connect Vercel Sandbox");
    // The form itself loads on demand.
    expect(html).toContain("Loading the Vercel form…");
    expect(html).toContain(">Sandbox connections<");
    expect(html).not.toContain("Sandbox provider");
    expect(html).not.toContain("Connect E2B");
    expect(html).not.toContain("Connect Daytona");
  });

  it("summarizes a configured connection without secret inputs", () => {
    const html = renderToStaticMarkup(
      <SandboxProviderSection
        canManage
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={{
          activeProvider: "vercel",
          connections: {
            daytona: null,
            e2b: null,
            vercel: {
              connectionRevision: "revision-vercel",
              lastValidatedAt: "2026-07-17T12:00:00.000Z",
              lastValidationError: null,
              projectId: "prj_123",
              projectName: "wallie-sandboxes",
              status: "connected",
              teamId: "team_123",
              tokenPreview: "vca_…1234",
              updatedAt: "2026-07-17T12:00:00.000Z",
              workspaceId: "00000000-0000-4000-8000-000000000001",
            },
          },
          enabledProviders: ["vercel", "e2b", "daytona"],
          revision: 1,
          updatedAt: null,
        }}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );

    expect(html).toContain("Vercel Sandbox connected");
    expect(html).toContain("vca_…1234");
    expect(html).toContain("Updated Jul 17, 2026");
    expect(html).toContain("Team ID");
    expect(html).toContain("team_123");
    expect(html).toContain("Project ID");
    expect(html).toContain("prj_123");
    expect(html).toContain("Replace connection");
    expect(html).toContain(
      "Set another connected provider as the workspace default before disconnecting this one.",
    );
    expect(html).not.toContain("Connect Vercel Sandbox");
    expect(html).not.toContain('type="password"');
  });

  it("labels an error-status connection as saved instead of connected", () => {
    const html = renderToStaticMarkup(
      <SandboxProviderSection
        canManage
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={{
          activeProvider: "vercel",
          connections: {
            daytona: null,
            e2b: null,
            vercel: {
              connectionRevision: "revision-vercel",
              lastValidatedAt: "2026-07-17T12:00:00.000Z",
              lastValidationError: "Vercel rejected the saved token.",
              projectId: "prj_123",
              projectName: "wallie-sandboxes",
              status: "error",
              teamId: "team_123",
              tokenPreview: "vca_…1234",
              updatedAt: "2026-07-17T12:00:00.000Z",
              workspaceId: "00000000-0000-4000-8000-000000000001",
            },
          },
          enabledProviders: ["vercel"],
          revision: 1,
          updatedAt: null,
        }}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );

    expect(html).toContain("Vercel Sandbox saved");
    expect(html).toContain("Wallie couldn’t validate the saved connection.");
    expect(html).toContain("vca_…1234");
    expect(html).not.toContain("Vercel Sandbox connected");
    expect(html).not.toContain('type="password"');
  });

  it("redacts unmasked short credential previews in the summary", () => {
    const html = renderToStaticMarkup(
      <SandboxProviderSection
        canManage={false}
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={{
          activeProvider: "e2b",
          connections: {
            daytona: null,
            e2b: {
              apiKeyPreview: "abcd",
              connectionRevision: "revision-e2b",
              lastValidatedAt: "2026-07-17T12:00:00.000Z",
              lastValidationError: null,
              status: "connected",
              template: null,
              updatedAt: "2026-07-17T12:00:00.000Z",
              workspaceId: "00000000-0000-4000-8000-000000000001",
            },
            vercel: null,
          },
          enabledProviders: ["e2b"],
          revision: 1,
          updatedAt: null,
        }}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );

    expect(html).toContain("E2B connected");
    expect(html).toContain("••••");
    expect(html).not.toContain("abcd");
    expect(html).not.toContain("Template");
  });

  it("shows the template a saved E2B connection runs from", () => {
    const html = renderToStaticMarkup(
      <SandboxProviderSection
        canManage={false}
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={{
          activeProvider: "e2b",
          connections: {
            daytona: null,
            e2b: {
              apiKeyPreview: "e2b_…1234",
              connectionRevision: "revision-e2b",
              lastValidatedAt: "2026-07-17T12:00:00.000Z",
              lastValidationError: null,
              status: "connected",
              template: "wallie-8gb",
              updatedAt: "2026-07-17T12:00:00.000Z",
              workspaceId: "00000000-0000-4000-8000-000000000001",
            },
            vercel: null,
          },
          enabledProviders: ["e2b"],
          revision: 1,
          updatedAt: null,
        }}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );

    expect(html).toContain("Template");
    expect(html).toContain("wallie-8gb");
  });

  it("redacts short credential previews even when they contain ellipsis characters", () => {
    const html = renderToStaticMarkup(
      <SandboxProviderSection
        canManage={false}
        onSettingsChange={vi.fn()}
        setFlashMessage={vi.fn()}
        settings={{
          activeProvider: "daytona",
          connections: {
            daytona: {
              apiKeyPreview: "a...b",
              apiUrl: "https://app.daytona.io/api",
              connectionRevision: "revision-daytona",
              lastValidatedAt: "2026-07-17T12:00:00.000Z",
              lastValidationError: null,
              status: "connected",
              target: "us",
              updatedAt: "2026-07-17T12:00:00.000Z",
              workspaceId: "00000000-0000-4000-8000-000000000001",
            },
            e2b: null,
            vercel: null,
          },
          enabledProviders: ["daytona"],
          revision: 1,
          updatedAt: null,
        }}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );

    expect(html).toContain("Daytona connected");
    expect(html).toContain("••••");
    expect(html).not.toContain("a...b");
  });
});
