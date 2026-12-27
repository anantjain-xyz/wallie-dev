import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { onboardingData } from "@/features/onboarding/fixtures";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import { SANDBOX_PROVIDER_IDS } from "@/lib/sandbox/types";

const mocked = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/features/onboarding/data", () => ({
  loadWorkspaceOnboardingData: mocked.load,
  updateWorkspaceOnboardingData: vi.fn(),
}));

import { GET } from "./route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const context = { params: Promise.resolve({ workspaceId }) };

const updatedAt = fc
  .integer({ max: 1_000_000, min: 0 })
  .map((minutes) => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString());
const shared = {
  connectionRevision: fc.uuid(),
  lastValidationError: fc.option(fc.string()),
  status: fc.constantFrom("connected" as const, "error" as const),
  updatedAt,
  workspaceId: fc.constant(workspaceId),
};
const apiKeyPreview = fc.option(fc.string());
const sandboxSettings: fc.Arbitrary<SandboxSettingsResponse> = fc.record({
  activeProvider: fc.constantFrom(...SANDBOX_PROVIDER_IDS),
  connections: fc.record({
    daytona: fc.option(
      fc.record({ ...shared, apiKeyPreview, apiUrl: fc.webUrl(), target: fc.option(fc.string()) }),
    ),
    e2b: fc.option(fc.record({ ...shared, apiKeyPreview, template: fc.option(fc.string()) })),
    vercel: fc.option(
      fc.record({
        ...shared,
        projectId: fc.string(),
        projectName: fc.option(fc.string()),
        teamId: fc.string(),
        tokenPreview: fc.option(fc.string()),
      }),
    ),
  }),
  enabledProviders: fc.shuffledSubarray([...SANDBOX_PROVIDER_IDS]),
  revision: fc.integer({ min: 1 }),
  updatedAt: fc.option(updatedAt),
});

describe("onboarding responses", () => {
  // Fix: ce247676 (#568)
  it("return the sandbox settings of the loaded onboarding data unchanged, for every provider and connection", async () => {
    await fc.assert(
      fc.asyncProperty(sandboxSettings, async (settings) => {
        const data: WorkspaceOnboardingData = onboardingData({ sandboxSettings: settings });
        mocked.load.mockResolvedValue({ data, ok: true });
        const response = await GET(new Request("http://localhost/onboarding"), context);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.sandboxSettings).toEqual(settings);
      }),
    );
  });
});
