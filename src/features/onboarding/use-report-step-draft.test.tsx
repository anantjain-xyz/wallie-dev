// @vitest-environment jsdom

import { cleanup, render, renderHook } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import {
  applyStepDraftReport,
  useClearStepDraftOnUnmount,
  useReportStepDraft,
  type KeyedOnboardingStepDraft,
} from "@/features/onboarding/use-report-step-draft";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

afterEach(cleanup);

const clean = { dirty: false, pending: false };

describe("applyStepDraftReport", () => {
  it("keys reports by step and clears the same step", () => {
    const pending = applyStepDraftReport(null, "pipeline", { dirty: false, pending: true });
    expect(pending).toEqual({ dirty: false, pending: true, step: "pipeline" });
    expect(applyStepDraftReport(pending, "pipeline", clean)).toEqual({
      ...clean,
      step: "pipeline",
    });
  });

  it("does not let a clean report from another step wipe the current draft", () => {
    const dirty: KeyedOnboardingStepDraft = { dirty: true, pending: false, step: "sandbox" };
    expect(applyStepDraftReport(dirty, "pipeline", clean)).toBe(dirty);
  });

  it("replaces another step's draft with a non-clean report", () => {
    const stale: KeyedOnboardingStepDraft = { dirty: false, pending: true, step: "pipeline" };
    expect(applyStepDraftReport(stale, "sandbox", { dirty: true, pending: false })).toEqual({
      dirty: true,
      pending: false,
      step: "sandbox",
    });
  });
});

describe("useReportStepDraft", () => {
  it("reports changes and clears the draft on unmount", () => {
    const report = vi.fn<(state: OnboardingStepDraftState) => void>();
    const { rerender, unmount } = renderHook(
      (draft: OnboardingStepDraftState) => useReportStepDraft(report, draft),
      { initialProps: clean },
    );
    expect(report).toHaveBeenLastCalledWith(clean);

    rerender({ dirty: true, pending: true });
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: true });

    report.mockClear();
    unmount();
    expect(report).toHaveBeenCalledExactlyOnceWith(clean);
  });

  it("clears without a report when only clearing on unmount", () => {
    const report = vi.fn<(state: OnboardingStepDraftState) => void>();
    const { unmount } = renderHook(() => useClearStepDraftOnUnmount(report));
    expect(report).not.toHaveBeenCalled();
    unmount();
    expect(report).toHaveBeenCalledExactlyOnceWith(clean);
  });

  it("keeps the next step's draft when the previous step unmounts", () => {
    let latest: KeyedOnboardingStepDraft | null = null;

    function Step({
      draft,
      onDraftStateChange,
    }: {
      draft: OnboardingStepDraftState;
      onDraftStateChange: (state: OnboardingStepDraftState) => void;
    }) {
      useReportStepDraft(onDraftStateChange, draft);
      return null;
    }

    function Page({ step }: { step: WorkspaceOnboardingStep }) {
      const [stepDraft, setStepDraft] = useState<KeyedOnboardingStepDraft | null>(null);
      latest = stepDraft;
      const onDraftStateChange = useCallback(
        (draft: OnboardingStepDraftState) =>
          setStepDraft((current) => applyStepDraftReport(current, step, draft)),
        [step],
      );
      return step === "pipeline" ? (
        <Step
          key="pipeline"
          draft={{ dirty: false, pending: true }}
          onDraftStateChange={onDraftStateChange}
        />
      ) : (
        <Step
          key="sandbox"
          draft={{ dirty: true, pending: false }}
          onDraftStateChange={onDraftStateChange}
        />
      );
    }

    const { rerender, unmount } = render(<Page step="pipeline" />);
    expect(latest).toEqual({ dirty: false, pending: true, step: "pipeline" });

    rerender(<Page step="sandbox" />);
    expect(latest).toEqual({ dirty: true, pending: false, step: "sandbox" });

    unmount();
  });
});
