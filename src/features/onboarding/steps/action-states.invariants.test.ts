import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
  configuredPipeline,
  onboardingData,
  verificationCheck,
  verificationData,
  workspaceSecret,
} from "@/features/onboarding/fixtures";
import { getSetupVerificationChecklist } from "@/features/onboarding/verification-presentation";
import {
  WORKSPACE_ONBOARDING_STATUSES,
  WORKSPACE_ONBOARDING_STEPS,
} from "@/lib/onboarding/contracts";

import {
  linearStepActionState,
  pipelineStepActionState,
  pipelineStepReviewed,
  verifyStepActionState,
  type LinearKeyCheck,
} from "./action-states";

const finishedAt = "2026-05-17T09:00:00.000Z";
const steps = [...WORKSPACE_ONBOARDING_STEPS];

describe("pipeline step", () => {
  // Fix: ce1bdb3c (#304)
  it("counts as reviewed only once setup finished or the pipeline step was completed, whatever pipeline the workspace was seeded with", () => {
    const stage = configuredPipeline.stages[0]!;
    fc.assert(
      fc.property(
        fc.option(fc.integer({ max: 4, min: 0 })),
        fc.constantFrom(...WORKSPACE_ONBOARDING_STATUSES),
        fc.constantFrom(null, null, finishedAt),
        fc.subarray(steps),
        (stageCount, status, completedAt, completedSteps) => {
          const pipeline =
            stageCount === null
              ? null
              : {
                  ...configuredPipeline,
                  stages: Array.from({ length: stageCount }, (_, index) => ({
                    ...stage,
                    id: `stage-${index}`,
                    name: `Stage ${index}`,
                  })),
                };
          const data = onboardingData({
            onboarding: { completedAt, completedSteps, status },
            pipeline,
          });
          const reviewed =
            status === "completed" || completedAt !== null || completedSteps.includes("pipeline");
          expect(pipelineStepReviewed(data)).toBe(reviewed);
          // Until then the footer names the stages that Continue would accept.
          const { continueLabel } = pipelineStepActionState(data);
          expect(continueLabel !== undefined).toBe(!reviewed && pipeline !== null);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("linear step", () => {
  // Fix: 4b180b85 (#1262)
  it("blocks Continue without a saved or accepted key, whether the step was skipped, completed or untouched", () => {
    const outcomes = [
      { completedSteps: [], skippedSteps: [] },
      { completedSteps: ["linear" as const], skippedSteps: [] },
      { completedSteps: [], skippedSteps: ["linear" as const] },
    ];
    const checks: (LinearKeyCheck | null)[] = [null, "untested", "failed", "passed"];
    for (const outcome of outcomes) {
      for (const status of WORKSPACE_ONBOARDING_STATUSES) {
        for (const configured of [false, true]) {
          for (const secret of [false, true]) {
            for (const keyCheck of checks) {
              const data = onboardingData({
                linearSecret: secret ? workspaceSecret("LINEAR_API_KEY") : null,
                onboarding: { ...outcome, status },
                setupHealth: {
                  linearKey: { configured, status: "missing", updatedAt: null },
                },
              });
              // Only this visit's test, or else a key the server holds, lets Continue through.
              const allowed = keyCheck === null ? configured || secret : keyCheck === "passed";
              expect(
                linearStepActionState(data, keyCheck).continueBlockedReason === null,
                JSON.stringify({ configured, keyCheck, outcome, secret, status }),
              ).toBe(allowed);
            }
          }
        }
      }
    }
  });
});

describe("verify step", () => {
  /** What fits beside Back in one footer row of a 390px phone (228px at 13px semibold, 7px a letter). */
  const longestLabel = 32;

  // Fix: b941da70 (#1267)
  it("keeps every fixed label of its primary action short enough for one footer row on a 390px phone", () => {
    const labels = new Set<string>();
    const blockers = [null, ...getSetupVerificationChecklist(verificationData())];
    for (const blocker of blockers) {
      for (const check of [null, "running", "success", "error"] as const) {
        for (const completedAt of [null, finishedAt]) {
          for (const pending of [null, "finishing", "refreshing", "starting"] as const) {
            for (const needsRefresh of [false, true]) {
              for (const hasStages of [false, true]) {
                const data = verificationData();
                const { setupHealth } = data;
                setupHealth.latestSandboxCapabilityCheck = check && verificationCheck(check);
                setupHealth.defaultPipeline.configured = hasStages;
                data.onboarding = { ...data.onboarding, completedAt };
                const state = verifyStepActionState(data, {
                  checklist: getSetupVerificationChecklist(data).map((item) => ({
                    ...item,
                    passed: item.id !== blocker?.id,
                  })),
                  formId: "verify",
                  needsRefresh,
                  onFinish: vi.fn(),
                  onOpenStep: vi.fn(),
                  onRefresh: vi.fn(),
                  pending,
                });
                labels.add(state.continueLabel!).add(state.continuePendingLabel ?? "");
              }
            }
          }
        }
      }
    }
    // Every recovery, run, refresh and finish label, so none escapes the limit.
    for (const label of ["Open pipeline step", "Refresh checks", "Checking…", "Finish setup"]) {
      expect(labels).toContain(label);
    }
    expect(labels.size).toBeGreaterThan(8);
    expect([...labels].filter((label) => label.length > longestLabel)).toEqual([]);
  });
});
