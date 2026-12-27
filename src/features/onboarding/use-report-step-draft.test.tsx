// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import {
  applyStepDraftReport,
  useReportStepDraft,
} from "@/features/onboarding/use-report-step-draft";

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
});
