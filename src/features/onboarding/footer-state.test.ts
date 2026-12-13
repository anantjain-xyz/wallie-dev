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
const continueDefaults = { form: null, pendingLabel: "Saving…" };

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
      continue: { ...idle, ...continueDefaults, blockedReason: null, label: "Continue" },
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

  it("puts a step's own primary action in Continue's place, Verify included", () => {
    const continueAction = () => undefined;
    expect(
      resolveStepFooterState(
        input({
          activeStep: "verify",
          report: {
            continueAction,
            continueBlockedReason: null,
            continueLabel: "Finish setup",
            step: "verify",
          },
        }),
      ),
    ).toEqual({
      back: idle,
      continue: { ...idle, ...continueDefaults, blockedReason: null, label: "Finish setup" },
      kind: "steps",
      skip: null,
    });
    // A form action submits the step's form; its in-flight label keeps Continue waiting.
    expect(
      resolveStepFooterState(
        input({
          activeStep: "verify",
          report: {
            continueBlockedReason: null,
            continueForm: "onboarding-verification",
            continueLabel: "Verify setup",
            continuePendingLabel: "Starting…",
            step: "verify",
          },
        }),
      ),
    ).toMatchObject({
      continue: {
        disabled: true,
        form: "onboarding-verification",
        label: "Verify setup",
        pending: true,
        pendingLabel: "Starting…",
      },
    });
    // Verify follows the same rule as every step: Continue waits until it reports.
    expect(resolveStepFooterState(input({ activeStep: "verify", report: null }))).toMatchObject({
      continue: { disabled: true, label: "Continue" },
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
          ...continueDefaults,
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
    const completed = { action: null, disabled: false, kind: "completed", review: true };
    expect(resolveStepFooterState(input({ onboardingCompleted: true }))).toEqual(completed);
    expect(resolveStepFooterState(input({ canManage: false, onboardingCompleted: true }))).toEqual(
      completed,
    );
    // Steps that only advance have nothing to add once setup is finished.
    expect(
      resolveStepFooterState(
        input({
          onboardingCompleted: true,
          report: {
            continueBlockedReason: null,
            continueLabel: "Save and continue",
            step: "sandbox",
          },
        }),
      ),
    ).toEqual(completed);
  });

  it("keeps Verify's own primary action after setup has finished, for managers only", () => {
    const report = {
      continueBlockedReason: null,
      continueForm: "onboarding-verification",
      continueLabel: "Verify again",
      step: "verify" as const,
    };
    expect(
      resolveStepFooterState(
        input({
          activeStep: "verify",
          navigationDisabled: true,
          onboardingCompleted: true,
          report,
        }),
      ),
    ).toEqual({
      action: {
        blockedReason: null,
        disabled: true,
        form: "onboarding-verification",
        label: "Verify again",
        pending: false,
        pendingLabel: "Saving…",
      },
      disabled: true,
      kind: "completed",
      review: false,
    });
    expect(
      resolveStepFooterState(
        input({ activeStep: "verify", canManage: false, onboardingCompleted: true, report }),
      ),
    ).toEqual({ action: null, disabled: false, kind: "completed", review: false });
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
      action: {
        blockedReason: null,
        disabled: false,
        form: null,
        label: "Save changes",
        pending: false,
        pendingLabel: "Saving…",
      },
      disabled: false,
      kind: "completed",
      review: true,
    });
    expect(saving({ savingAction: "continue" })).toMatchObject({ action: { pending: true } });
    expect(
      saving({
        report: {
          continueBlockedReason: "Fix the highlighted agent settings to continue.",
          continueLabel: "Save and continue",
          onBeforeContinue,
          step: "runtime",
        },
      }),
    ).toMatchObject({
      action: {
        blockedReason: "Fix the highlighted agent settings to continue.",
        disabled: true,
        label: "Save changes",
      },
    });
    // Members can't save, and a stale report from another step offers nothing.
    expect(saving({ canManage: false })).toMatchObject({ action: null });
    expect(saving({ activeStep: "sandbox" })).toMatchObject({ action: null });
  });
});
