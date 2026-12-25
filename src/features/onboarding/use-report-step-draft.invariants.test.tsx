// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";

import { verificationData } from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import type {
  OnboardingStepDraftState,
  OnboardingStepProps,
} from "@/features/onboarding/steps/types";
import {
  applyStepDraftReport,
  type KeyedOnboardingStepDraft,
  useReportStepDraft,
} from "@/features/onboarding/use-report-step-draft";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

/** The draft of the editor mounted in the step; null when the step shows its read view. */
let editor: OnboardingStepDraftState | null = null;
let changeData: OnboardingStepProps["onDataChange"] | null = null;
const listeners = new Set<() => void>();

type Reporter = OnboardingStepProps["onDraftStateChange"];

function Editor({ draft, report }: { draft: OnboardingStepDraftState; report: Reporter }) {
  useReportStepDraft(report, draft);
  return null;
}

function FakeStep({ onDataChange, onDraftStateChange }: OnboardingStepProps) {
  changeData = onDataChange;
  const draft = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => editor,
  );
  return draft ? <Editor draft={draft} report={onDraftStateChange} /> : null;
}

vi.mock("@/features/onboarding/steps/active-step", () => ({
  ActiveOnboardingStep: (props: OnboardingStepProps & { step: string }) => (
    <FakeStep key={props.step} {...props} />
  ),
}));

const draftArbitrary = fc.option(fc.record({ dirty: fc.boolean(), pending: fc.boolean() }), {
  freq: 2,
});
const moveArbitrary = fc.record({
  draft: draftArbitrary,
  step: fc.option(fc.constantFrom(...WORKSPACE_ONBOARDING_STEPS), { freq: 1 }),
});

function leavingWarns() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("OnboardingPageClient", () => {
  // Fix: 4fa892f9 (#1235)
  it("locks navigation and warns before leaving only for the draft of the editor mounted now, whatever unmounted before", () => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    fc.assert(
      fc.property(
        fc.array(moveArbitrary, { maxLength: 6 }),
        fc.boolean(),
        fc.array(moveArbitrary, { maxLength: 6 }),
        (before, dirty, after) => {
          editor = null;
          render(<OnboardingPageClient initialData={verificationData()} />);
          // Every run includes the reported case: a save that unmounts its own editor.
          const saveThatUnmounts = [
            { draft: { dirty, pending: true }, step: null },
            { draft: null, step: null },
          ];
          try {
            for (const { draft, step } of [...before, ...saveThatUnmounts, ...after]) {
              act(() => {
                editor = draft;
                for (const listener of listeners) listener();
                if (step) {
                  changeData?.((current) => ({
                    ...current,
                    onboarding: { ...current.onboarding, currentStep: step },
                  }));
                }
              });
              const locked = screen
                .getByRole("button", { name: "Exit setup" })
                .matches(":disabled");
              expect({ draft, locked, warns: leavingWarns() }).toEqual({
                draft,
                locked: draft?.pending ?? false,
                warns: Boolean(draft && (draft.pending || draft.dirty)),
              });
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 20 },
    );
    vi.restoreAllMocks();
  });
});

describe("applyStepDraftReport", () => {
  const isClean = (draft: OnboardingStepDraftState) => !draft.dirty && !draft.pending;

  // Fix: 4fa892f9 (#1235)
  it("keeps the draft of the step open now when an earlier step's clear arrives, however late", () => {
    const visitArbitrary = fc.record({
      /** How many reports of later steps arrive before this step's clear. */
      clearedAfter: fc.nat({ max: 4 }),
      drafts: fc.array(fc.record({ dirty: fc.boolean(), pending: fc.boolean() }), {
        maxLength: 3,
        minLength: 1,
      }),
    });
    fc.assert(
      fc.property(
        fc.shuffledSubarray([...WORKSPACE_ONBOARDING_STEPS], { minLength: 2 }),
        fc.array(visitArbitrary, {
          maxLength: WORKSPACE_ONBOARDING_STEPS.length,
          minLength: WORKSPACE_ONBOARDING_STEPS.length,
        }),
        (steps, visits) => {
          let shown: KeyedOnboardingStepDraft | null = null;
          let clears: { due: number; step: (typeof steps)[number] }[] = [];
          steps.forEach((step, index) => {
            for (const draft of visits[index]!.drafts) {
              shown = applyStepDraftReport(shown, step, draft);
              // The last step has no later reports to wait for.
              const now = clears.map(({ due, step: left }) => ({ due: due - 1, step: left }));
              const last = index === steps.length - 1;
              clears = now.filter(({ due }) => due > 0 && !last);
              for (const { step: left } of now.filter(({ due }) => due <= 0 || last)) {
                shown = applyStepDraftReport(shown, left, { dirty: false, pending: false });
              }
              if (!isClean(draft)) expect(shown).toEqual({ ...draft, step });
              else if (!clears.length) expect(shown && isClean(shown)).toBe(true);
            }
            clears.push({ due: visits[index]!.clearedAfter, step });
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});
