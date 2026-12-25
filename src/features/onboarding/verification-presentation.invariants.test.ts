import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { repository, verificationCheck, verificationData } from "@/features/onboarding/fixtures";
import {
  getSetupVerificationChecklist,
  getVerificationRecovery,
} from "@/features/onboarding/verification-presentation";
import {
  WORKSPACE_ONBOARDING_STEPS,
  type WorkspaceOnboardingStep,
} from "@/lib/onboarding/contracts";

const archivedFlags: fc.Arbitrary<boolean[]> = fc.oneof(
  fc.array(fc.boolean(), { maxLength: 4 }),
  fc.array(fc.constant<boolean>(true), { maxLength: 4 }),
);

/** Setup data with any recorded progress, repositories and default pipeline. */
const setupArbitrary = fc
  .record({
    archived: archivedFlags,
    completed: fc.oneof(
      fc.constant<WorkspaceOnboardingStep[]>([...WORKSPACE_ONBOARDING_STEPS]),
      fc.subarray<WorkspaceOnboardingStep>([...WORKSPACE_ONBOARDING_STEPS]),
    ),
    installed: fc.boolean(),
    pipeline: fc.constantFrom<"empty" | "missing" | "ready">("empty", "missing", "ready"),
  })
  .map((setup) => {
    const data = verificationData();
    data.onboarding.completedSteps = setup.completed;
    data.github.repositories = setup.archived.map((isArchived, index) =>
      repository(`repo-${index}`, { isArchived }),
    );
    data.setupHealth.githubInstallation.connected = setup.installed;
    if (setup.pipeline === "missing") data.pipeline = null;
    if (setup.pipeline === "empty") data.pipeline = { ...data.pipeline!, stages: [] };
    if (setup.pipeline !== "ready") {
      data.setupHealth.defaultPipeline = {
        ...data.setupHealth.defaultPipeline,
        configured: false,
        stageCount: 0,
        status: "missing",
      };
    }
    return { ...setup, data };
  });

function passed(data: ReturnType<typeof verificationData>, id: string) {
  return getSetupVerificationChecklist(data).find((item) => item.id === id)!.passed;
}

describe("getSetupVerificationChecklist", () => {
  // Fix: fad7b389 (#872)
  it("passes GitHub only while some repository is not archived, whatever progress was recorded", () => {
    fc.assert(
      fc.property(setupArbitrary, ({ archived, data }) => {
        if (passed(data, "github")) expect(archived).toContain(false);
      }),
      { numRuns: 200 },
    );
  });

  // Fix: fad7b389 (#872)
  it("passes Pipeline only while the default pipeline exists and has stages, whatever progress was recorded", () => {
    fc.assert(
      fc.property(setupArbitrary, ({ data, pipeline }) => {
        if (passed(data, "pipeline")) expect(pipeline).toBe("ready");
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 50b65470 (#929)
  it("asks to reconnect after an expired-credential failure exactly while the credential was not renewed since", () => {
    const expiredErrors = {
      codex: "The saved Codex credential has expired. Update the Codex credential in Settings.",
      cursor: "The Cursor connection expired. Reconnect Cursor in Settings.",
    };
    const checkedAt = Date.parse("2026-09-06T19:00:00.000Z");
    fc.assert(
      fc.property(
        fc.record({
          connected: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.boolean()),
          expired: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.boolean()),
          provider: fc.constantFrom<"codex" | "cursor">("codex", "cursor"),
          // Postgres and JavaScript write the same instant differently.
          suffix: fc.constantFrom("Z", "+00:00"),
          updatedAfterMs: fc.option(
            fc.oneof(fc.integer({ max: 5, min: -5 }), fc.integer({ max: 1e10, min: -1e10 })),
            { freq: 5 },
          ),
        }),
        ({ connected, expired, provider, suffix, updatedAfterMs }) => {
          const data = verificationData();
          const model = provider === "codex" ? "gpt-5.6-sol" : "composer-2";
          data.agentConfig = { agent_model: model, agent_provider: provider };
          data.setupHealth.agentConfig.values = data.agentConfig;
          data.setupHealth.latestSandboxCapabilityCheck = {
            ...verificationCheck("error"),
            agentModel: model,
            agentProvider: provider,
            checkedAt: new Date(checkedAt).toISOString(),
            errorText: expired ? expiredErrors[provider] : "The sandbox ran out of disk space.",
          };
          const credential = {
            connected,
            status: connected ? ("connected" as const) : ("missing" as const),
            updatedAt:
              updatedAfterMs === null
                ? null
                : new Date(checkedAt + updatedAfterMs).toISOString().replace("Z", suffix),
          };
          // The other provider's credential is always newer, which must not count.
          const newest = {
            connected: true,
            status: "connected" as const,
            updatedAt: new Date(checkedAt + 1e11).toISOString(),
          };
          const { codexConnection } = data.setupHealth;
          data.setupHealth.codexConnection = {
            ...codexConnection,
            ...(provider === "codex" ? credential : newest),
          };
          data.setupHealth.cursorConnection = {
            accountEmail: null,
            checkedAt: codexConnection.checkedAt,
            expiresAt: null,
            reconnectReason: null,
            reconnectRequired: false,
            ...(provider === "cursor" ? credential : newest),
          };

          const item = getSetupVerificationChecklist(data).find(({ id }) => id === "sandbox")!;
          expect(item).toMatchObject({ passed: false, statusLabel: "Failed" });
          const renewed = connected && updatedAfterMs !== null && updatedAfterMs > 0;
          const mustReconnect = expired && !renewed;
          expect(/reconnect|expired/iu.test(item.detail)).toBe(mustReconnect);
          expect(getVerificationRecovery(data, item)?.step ?? null).toBe(
            mustReconnect ? "runtime" : null,
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
