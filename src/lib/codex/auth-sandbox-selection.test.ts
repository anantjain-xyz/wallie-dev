import { describe, expect, it } from "vitest";

import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import type { SandboxProvider } from "@/lib/sandbox/types";

import {
  CodexAuthSandboxUnavailableError,
  codexAuthSandboxUnavailableMessage,
  selectCodexAuthSandboxProvider,
} from "./auth-sandbox-selection";

const NO_SANDBOX =
  "Connect a sandbox provider for this workspace before signing in with ChatGPT. A Codex access token or OpenAI API key doesn’t need a sandbox.";

type Status = "connected" | "error";

function preview(status: Status, lastValidationError: string | null = null) {
  return {
    apiKeyPreview: "key_…1234",
    apiUrl: "https://app.daytona.io/api",
    connectionRevision: "revision-1",
    lastValidatedAt: null,
    lastValidationError,
    status,
    target: null,
    template: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    workspaceId: "workspace-1",
  };
}

function settings(
  activeProvider: SandboxProvider,
  connections: Partial<Record<SandboxProvider, ReturnType<typeof preview>>>,
  enabledProviders: SandboxProvider[] = ["vercel", "e2b", "daytona"],
): SandboxSettingsResponse {
  return {
    activeProvider,
    connections: {
      daytona: connections.daytona ?? null,
      e2b: connections.e2b ?? null,
      vercel: (connections.vercel ?? null) as SandboxSettingsResponse["connections"]["vercel"],
    },
    enabledProviders,
    revision: 1,
    updatedAt: null,
  };
}

describe("selectCodexAuthSandboxProvider", () => {
  it("prefers the active provider when it is connected", () => {
    expect(
      selectCodexAuthSandboxProvider(
        settings("daytona", {
          daytona: preview("connected"),
          e2b: preview("connected"),
          vercel: preview("connected"),
        }),
      ),
    ).toBe("daytona");
  });

  it("falls back to the first connected provider in the fixed order", () => {
    expect(
      selectCodexAuthSandboxProvider(
        settings("vercel", { daytona: preview("connected"), e2b: preview("connected") }),
      ),
    ).toBe("e2b");
    expect(
      selectCodexAuthSandboxProvider(
        settings("e2b", { daytona: preview("connected"), vercel: preview("connected") }),
      ),
    ).toBe("vercel");
  });

  it("skips errored connections, including a Daytona URL the deployment no longer allows", () => {
    expect(
      selectCodexAuthSandboxProvider(
        settings("daytona", {
          daytona: preview("error", "Daytona API URL is not allowed by this Wallie deployment."),
          e2b: preview("error"),
        }),
      ),
    ).toBeNull();
  });

  it("skips connected providers the deployment disabled", () => {
    expect(
      selectCodexAuthSandboxProvider(
        settings("vercel", { vercel: preview("connected") }, ["e2b", "daytona"]),
      ),
    ).toBeNull();
  });
});

describe("codexAuthSandboxUnavailableMessage", () => {
  it("asks for any sandbox when the default provider has no saved connection", () => {
    expect(codexAuthSandboxUnavailableMessage(settings("vercel", {}))).toBe(NO_SANDBOX);
    expect(new CodexAuthSandboxUnavailableError().message).toBe(NO_SANDBOX);
  });

  it("names the saved default connection's validation error", () => {
    expect(
      codexAuthSandboxUnavailableMessage(
        settings("daytona", {
          daytona: preview("error", "Daytona API URL is not allowed by this Wallie deployment."),
        }),
      ),
    ).toBe(`Daytona API URL is not allowed by this Wallie deployment. ${NO_SANDBOX}`);
    expect(
      codexAuthSandboxUnavailableMessage(settings("e2b", { e2b: preview("error", "Bad key") })),
    ).toBe(`Bad key. ${NO_SANDBOX}`);
    expect(codexAuthSandboxUnavailableMessage(settings("e2b", { e2b: preview("error") }))).toBe(
      `The saved E2B connection is invalid. Reconnect it. ${NO_SANDBOX}`,
    );
  });

  it("names a default provider the deployment disabled", () => {
    expect(
      codexAuthSandboxUnavailableMessage(
        settings("vercel", { vercel: preview("connected") }, ["e2b"]),
      ),
    ).toBe(`Vercel Sandbox is disabled in this Wallie deployment. ${NO_SANDBOX}`);
  });
});
