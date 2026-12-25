import { describe, expect, it } from "vitest";

import { selectCodexAuthSandboxProvider } from "@/lib/codex/auth-sandbox-selection";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import type { SandboxProvider } from "@/lib/sandbox/types";

type Settings = Pick<
  SandboxSettingsResponse,
  "activeProvider" | "connections" | "enabledProviders"
>;
type Connection = "connected" | "error" | null;

const PROVIDERS: SandboxProvider[] = ["vercel", "e2b", "daytona"];
const CONNECTIONS: Connection[] = ["connected", "error", null];

function preview(status: Connection) {
  if (!status) return null;
  return {
    connectionRevision: "revision",
    lastValidatedAt: null,
    lastValidationError: null,
    status,
    updatedAt: "2026-12-01T00:00:00.000Z",
    workspaceId: "workspace",
  };
}

/** Every default provider, set of enabled providers and saved connection per provider. */
function everySettings(): Array<{ connected: SandboxProvider[]; settings: Settings }> {
  return PROVIDERS.flatMap((activeProvider) =>
    Array.from({ length: 2 ** PROVIDERS.length }, (_, mask) =>
      PROVIDERS.filter((_provider, index) => mask & (1 << index)),
    ).flatMap((enabledProviders) =>
      CONNECTIONS.flatMap((vercel) =>
        CONNECTIONS.flatMap((e2b) =>
          CONNECTIONS.map((daytona) => {
            const status = { daytona, e2b, vercel };
            const e2bPreview = preview(e2b);
            const daytonaPreview = preview(daytona);
            const vercelPreview = preview(vercel);
            return {
              // Listed in the documented fallback order.
              connected: PROVIDERS.filter(
                (provider) =>
                  status[provider] === "connected" && enabledProviders.includes(provider),
              ),
              settings: {
                activeProvider,
                connections: {
                  daytona: daytonaPreview && {
                    ...daytonaPreview,
                    apiKeyPreview: null,
                    apiUrl: "https://app.daytona.io/api",
                    target: null,
                  },
                  e2b: e2bPreview && { ...e2bPreview, apiKeyPreview: null, template: null },
                  vercel: vercelPreview && {
                    ...vercelPreview,
                    projectId: "project",
                    projectName: null,
                    teamId: "team",
                    tokenPreview: null,
                  },
                },
                enabledProviders,
              },
            };
          }),
        ),
      ),
    ),
  );
}

describe("the sandbox provider for ChatGPT sign-in", () => {
  // Fix: 709a7ddf (#1256)
  it("is the default provider when usable, else the first enabled connected one, for all settings", () => {
    const cases = everySettings();
    expect(cases).toHaveLength(3 * 8 * 27);
    const wrong = cases.flatMap(({ connected, settings }) => {
      const expected = connected.includes(settings.activeProvider)
        ? settings.activeProvider
        : (connected[0] ?? null);
      const actual = selectCodexAuthSandboxProvider(settings);
      return actual === expected ? [] : [{ actual, connected, expected, settings }];
    });
    expect(wrong).toEqual([]);
  });
});
