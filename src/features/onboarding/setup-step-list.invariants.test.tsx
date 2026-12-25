// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { getOnboardingStepRailItems } from "@/features/onboarding/flow";
import { SetupStepList } from "@/features/onboarding/setup-step-list";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";

const optional = ["linear", "runtime"] as const;
const statusWords = [
  "Not finished",
  "Blocked",
  "Completed",
  "Needs check",
  "Not recorded",
  "Skipped",
  "Current step",
];
/** What the row's glyph reads as, besides the step's own number. */
const glyphWord = { "!": "Needs check", "✓": "Completed" };

const setup = fc.record({
  active: fc.constantFrom(...WORKSPACE_ONBOARDING_STEPS),
  completed: fc.subarray([...WORKSPACE_ONBOARDING_STEPS]),
  finished: fc.constantFrom("never", "now", "before"),
  needsAttention: fc.boolean(),
  skipped: fc.subarray([...optional]),
});
type Setup = typeof setup extends fc.Arbitrary<infer T> ? T : never;

/** Renders the list for one setup state and reads what each row shows. */
function rowsOf({ active, completed, finished, needsAttention, skipped }: Setup) {
  cleanup();
  render(
    <SetupStepList
      canSelect
      hasCompletedBefore={finished !== "never"}
      items={getOnboardingStepRailItems({
        ...onboardingData().onboarding,
        completedSteps: completed,
        currentStep: active,
        skippedSteps: skipped,
        status: finished === "now" ? "completed" : "in_progress",
      })}
      onSelect={vi.fn()}
      verificationNeedsAttention={needsAttention}
    />,
  );
  const rows = within(screen.getByRole("list")).getAllByRole("button");
  cleanup();
  expect(rows).toHaveLength(WORKSPACE_ONBOARDING_STEPS.length);
  return rows.map((row, index) => {
    const step = WORKSPACE_ONBOARDING_STEPS[index]!;
    const glyph = row.firstElementChild!;
    return {
      current: row.getAttribute("aria-current") === "step",
      done: finished === "now" || completed.includes(step),
      glyph: glyph.querySelector("svg") ? "✓" : glyph.textContent!,
      skipped: skipped.some((skippedStep) => skippedStep === step),
      step,
      words: statusWords.flatMap((word) =>
        Array.from({ length: row.textContent!.split(word).length - 1 }, () => word),
      ),
    };
  });
}

describe("setup step list", () => {
  // Fix: 3c1d60dd (#940)
  it("never shows Verify as completed while verification needs attention, whatever was finished before", () => {
    fc.assert(
      fc.property(setup, fc.constantFrom("now", "before"), (state, finished) => {
        const completed = [...new Set([...state.completed, "verify" as const])];
        for (const variant of [state, { ...state, completed, finished } as Setup]) {
          const verify = rowsOf({ ...variant, needsAttention: true }).at(-1)!;
          expect(verify.words).not.toContain("Completed");
          expect(verify.glyph).not.toBe("✓");
          if (verify.done) expect(verify).toMatchObject({ glyph: "!", words: ["Needs check"] });
        }
      }),
      { numRuns: 25 },
    );
  });

  // Fix: 3c1d60dd (#940)
  it("shows an optional step as not recorded, never completed, once setup has finished, unless it was skipped", () => {
    fc.assert(
      fc.property(setup, (state) => {
        for (const finished of ["now", "before"] as const) {
          for (const row of rowsOf({ ...state, finished })) {
            if (!optional.some((step) => step === row.step) || !row.done) continue;
            expect(row.words, row.step).toEqual([row.skipped ? "Skipped" : "Not recorded"]);
            expect(row.glyph, row.step).not.toBe("✓");
          }
        }
      }),
      { numRuns: 25 },
    );
  });

  // Fix: 3e234a17 (#1254)
  it("gives every row one status word (none on an unfinished active row) that matches its glyph, and marks exactly the active row current", () => {
    fc.assert(
      fc.property(setup, (state) => {
        // First revisit a completed step, the state that used to show two signals.
        for (const variant of [{ ...state, completed: [...WORKSPACE_ONBOARDING_STEPS] }, state]) {
          for (const [index, row] of rowsOf(variant).entries()) {
            expect(row.current, row.step).toBe(row.step === variant.active);
            const unfinished = !row.done && !row.skipped;
            expect(row.words, row.step).toHaveLength(row.current && unfinished ? 0 : 1);
            const fromGlyph = glyphWord[row.glyph as keyof typeof glyphWord];
            if (fromGlyph) expect(row.words, row.step).toEqual([fromGlyph]);
            else {
              expect(row.glyph, row.step).toBe(String(index + 1));
              for (const word of Object.values(glyphWord)) expect(row.words).not.toContain(word);
            }
          }
        }
      }),
      { numRuns: 25 },
    );
  });
});
