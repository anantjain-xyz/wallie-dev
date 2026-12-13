import { describe, expect, it } from "vitest";

import {
  applyStepActionStateReport,
  resolveStepFooterState,
  type KeyedOnboardingStepActionState,
  type StepFooterInput,
} from "@/features/onboarding/footer-state";

function input(overrides: Partial<StepFooterInput> = {}): StepFooterInput {
  return {
    activeStep: "sandbox",
    canGoBack: true,
    canManage: true,
    navigationDisabled: false,
    onboardingCompleted: false,
    report: { continueBlockedReason: null, step: "sandbox" },
    savingAction: null,
    ...overrides,
  };
}

const idle = { disabled: false, pending: false };

describe("applyStepActionStateReport", () => {
  it("keys reports by step", () => {
    expect(applyStepActionStateReport(null, "github", { continueBlockedReason: "Why" })).toEqual({
      continueBlockedReason: "Why",
      step: "github",
    });
  });

  it("clears only the same step's report", () => {
    const linear: KeyedOnboardingStepActionState = {
      continueBlockedReason: null,
      step: "linear",
    };
    expect(applyStepActionStateReport(linear, "linear", null)).toBeNull();
    // The previous step unmounting after the next one reported must not wipe the new report.
    expect(applyStepActionStateReport(linear, "pipeline", null)).toBe(linear);
  });

  it("replaces another step's report", () => {
    const stale: KeyedOnboardingStepActionState = { continueBlockedReason: "Old", step: "github" };
    expect(
      applyStepActionStateReport(stale, "repository", { continueBlockedReason: null }),
    ).toEqual({ continueBlockedReason: null, step: "repository" });
  });
});

describe("resolveStepFooterState", () => {
  it("offers Back and an enabled Continue when the step can advance", () => {
    expect(resolveStepFooterState(input())).toEqual({
      back: idle,
      continue: { ...idle, blockedReason: null, label: "Continue" },
      kind: "steps",
      skip: null,
    });
  });

  it("keeps Continue visible but disabled with the step's reason", () => {
    const state = resolveStepFooterState(
      input({
        report: {
          continueBlockedReason: "Connect a sandbox provider to continue.",
          step: "sandbox",
        },
      }),
    );
    expect(state).toMatchObject({
      continue: {
        blockedReason: "Connect a sandbox provider to continue.",
        disabled: true,
        label: "Continue",
      },
      kind: "steps",
    });
  });

  it("waits with a disabled Continue and no reason until the active step reports", () => {
    for (const report of [null, { continueBlockedReason: null, step: "github" as const }]) {
      expect(resolveStepFooterState(input({ report }))).toMatchObject({
        continue: { blockedReason: null, disabled: true },
        kind: "steps",
      });
    }
  });

  it("uses the step's Continue label", () => {
    expect(
      resolveStepFooterState(
        input({
          report: {
            continueBlockedReason: null,
            continueLabel: "Save and continue",
            step: "sandbox",
          },
        }),
      ),
    ).toMatchObject({ continue: { disabled: false, label: "Save and continue" } });
  });

  it("offers Skip on skippable steps with the step's label", () => {
    expect(
      resolveStepFooterState(
        input({
          activeStep: "linear",
          report: {
            continueBlockedReason: "Save a Linear API key to continue.",
            skipLabel: "Skip Linear",
            step: "linear",
          },
        }),
      ),
    ).toMatchObject({
      continue: { blockedReason: "Save a Linear API key to continue.", disabled: true },
      skip: { ...idle, label: "Skip Linear" },
    });
    // Skip is the flow's rule: before the step reports it is already there, with a plain label.
    expect(resolveStepFooterState(input({ activeStep: "runtime", report: null }))).toMatchObject({
      skip: { label: "Skip" },
    });
  });

  it("never offers Skip on a required step, and lets a step withhold it", () => {
    expect(
      resolveStepFooterState(input({ report: { continueBlockedReason: null, step: "sandbox" } })),
    ).toMatchObject({ skip: null });
    expect(
      resolveStepFooterState(
        input({
          activeStep: "runtime",
          report: { continueBlockedReason: null, skippable: false, step: "runtime" },
        }),
      ),
    ).toMatchObject({ skip: null });
  });

  it("leaves Continue to steps that advance themselves, and to Verify", () => {
    expect(
      resolveStepFooterState(
        input({
          activeStep: "pipeline",
          report: { continueBlockedReason: null, continueInStep: true, step: "pipeline" },
        }),
      ),
    ).toEqual({ back: idle, continue: null, kind: "steps", skip: null });
    expect(resolveStepFooterState(input({ activeStep: "verify", report: null }))).toEqual({
      back: idle,
      continue: null,
      kind: "steps",
      skip: null,
    });
  });

  it("hides Back on the first step", () => {
    expect(
      resolveStepFooterState(
        input({
          activeStep: "github",
          canGoBack: false,
          report: { continueBlockedReason: null, step: "github" },
        }),
      ),
    ).toMatchObject({ back: null });
  });

  it("disables every action while something is saving and marks the pending one", () => {
    const report = {
      continueBlockedReason: null,
      skipLabel: "Skip Linear",
      step: "linear" as const,
    };
    for (const savingAction of ["back", "skip", "continue"]) {
      const state = resolveStepFooterState(
        input({ activeStep: "linear", navigationDisabled: true, report, savingAction }),
      );
      expect(state).toEqual({
        back: { disabled: true, pending: savingAction === "back" },
        continue: {
          blockedReason: null,
          disabled: true,
          label: "Continue",
          pending: savingAction === "continue",
        },
        kind: "steps",
        skip: { disabled: true, label: "Skip Linear", pending: savingAction === "skip" },
      });
    }
  });

  it("shows nothing to members who can't change setup", () => {
    expect(resolveStepFooterState(input({ canManage: false }))).toEqual({ kind: "hidden" });
  });

  it("offers the verification review once setup has finished", () => {
    expect(resolveStepFooterState(input({ onboardingCompleted: true }))).toEqual({
      disabled: false,
      kind: "completed",
      save: null,
    });
    expect(resolveStepFooterState(input({ canManage: false, onboardingCompleted: true }))).toEqual({
      disabled: false,
      kind: "completed",
      save: null,
    });
    expect(
      resolveStepFooterState(
        input({ activeStep: "verify", navigationDisabled: true, onboardingCompleted: true }),
      ),
    ).toEqual({ kind: "hidden" });
  });

  it("keeps Save for a finished step that saves its edits through Continue", () => {
    const onBeforeContinue = async () => true;
    const saving = (overrides: Partial<StepFooterInput> = {}) =>
      resolveStepFooterState(
        input({
          activeStep: "runtime",
          onboardingCompleted: true,
          report: { continueBlockedReason: null, onBeforeContinue, step: "runtime" },
          ...overrides,
        }),
      );
    expect(saving()).toEqual({
      disabled: false,
      kind: "completed",
      save: { blockedReason: null, disabled: false, pending: false },
    });
    expect(saving({ savingAction: "save" })).toMatchObject({ save: { pending: true } });
    expect(
      saving({
        report: {
          continueBlockedReason: "Fix the highlighted agent settings to continue.",
          onBeforeContinue,
          step: "runtime",
        },
      }),
    ).toMatchObject({
      save: { blockedReason: "Fix the highlighted agent settings to continue.", disabled: true },
    });
    // Members can't save, and a stale report from another step offers nothing.
    expect(saving({ canManage: false })).toMatchObject({ save: null });
    expect(saving({ activeStep: "sandbox" })).toMatchObject({ save: null });
  });
});
