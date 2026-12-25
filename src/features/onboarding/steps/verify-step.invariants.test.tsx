// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { verificationCheck, verificationData } from "@/features/onboarding/fixtures";
import VerifyStep from "@/features/onboarding/steps/verify-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Still running on the server for the whole test, so the step keeps asking. */
const running = verificationCheck("running");

function RunningCheck() {
  const [data, setData] = useState(() => {
    const initial = verificationData();
    initial.setupHealth.latestSandboxCapabilityCheck = running;
    return initial;
  });
  const props = {
    data,
    isSaving: false,
    // Stable, as in the page: the step restarts its timer when this changes.
    onDataChange: setData,
    onSelectStep: () => undefined,
  } as unknown as OnboardingStepProps;
  return <VerifyStep {...props} />;
}

type Poll = { end: number | null; start: number };

const answerArbitrary = fc.record({
  /** Null hangs until the page gives up. */
  delay: fc.oneof(
    { arbitrary: fc.integer({ max: 1_500, min: 0 }), weight: 2 },
    { arbitrary: fc.integer({ max: 30_000, min: 2_100 }), weight: 2 },
    { arbitrary: fc.constant(null), weight: 1 },
  ),
  kind: fc.constantFrom<"check" | "empty" | "error">("check", "empty", "error"),
});

function respond(kind: "check" | "empty" | "error") {
  if (kind === "check") return Response.json({ check: running });
  if (kind === "empty") return Response.json({ check: null });
  return Response.json({ error: "boom" }, { status: 500 });
}

function stubPolls(answers: { delay: number | null; kind: "check" | "empty" | "error" }[]) {
  const polls: Poll[] = [];
  // Vitest's fake timers don't reach the platform's AbortSignal.timeout clock.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
    const answer = answers[polls.length % answers.length]!;
    const poll: Poll = { end: null, start: Date.now() };
    polls.push(poll);
    return new Promise<Response>((resolve, reject) => {
      const finish = (settle: () => void) => {
        poll.end ??= Date.now();
        settle();
      };
      if (answer.delay !== null) {
        setTimeout(() => finish(() => resolve(respond(answer.kind))), answer.delay);
      }
      init?.signal?.addEventListener("abort", () =>
        finish(() => reject(new DOMException("Aborted", "AbortError"))),
      );
    });
  });
  return polls;
}

const WATCHED_MS = 60_000;

describe("VerifyStep while a check runs", () => {
  // Fix: 50b65470 (#929)
  it("has at most one status request in flight, for any response delays", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 9_000, min: 2_100 }),
        fc.array(answerArbitrary, { maxLength: 5 }),
        async (slowDelay, answers) => {
          vi.useFakeTimers();
          const polls = stubPolls([{ delay: slowDelay, kind: "check" }, ...answers]);
          render(<RunningCheck />);
          await act(() => vi.advanceTimersByTimeAsync(WATCHED_MS));
          expect(polls.length).toBeGreaterThan(1);
          const overlapping = polls.filter(({ start }, index) =>
            polls.some(({ end }, other) => other < index && (end === null || end > start)),
          );
          expect(overlapping).toEqual([]);
          cleanup();
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 50b65470 (#929)
  it("gives up on every status request within 10 seconds and then asks again, for any response delays", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(answerArbitrary, { maxLength: 4 }),
        fc.array(answerArbitrary, { maxLength: 2 }),
        async (before, after) => {
          vi.useFakeTimers();
          const hung = { delay: null, kind: "check" as const };
          const polls = stubPolls([...before, hung, ...after]);
          render(<RunningCheck />);
          await act(() => vi.advanceTimersByTimeAsync(WATCHED_MS + 20_000));
          const now = Date.now();
          const tooLong = polls.filter(({ end, start }) => (end ?? now) - start > 10_000);
          expect(tooLong).toEqual([]);
          expect(now - polls.at(-1)!.start).toBeLessThanOrEqual(12_000);
          cleanup();
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 50b65470 (#929)
  it("shows an alert exactly while the latest answer carried no check, for any order of answers", async () => {
    const kindArbitrary = fc.constantFrom<"check" | "empty" | "error">("check", "empty", "error");
    await fc.assert(
      fc.asyncProperty(
        fc.array(kindArbitrary, { maxLength: 4 }),
        fc.array(kindArbitrary, { maxLength: 3 }),
        async (before, after) => {
          vi.useFakeTimers();
          const kinds = [...before, "check" as const, "empty" as const, ...after];
          stubPolls(kinds.map((kind) => ({ delay: 0, kind })));
          render(<RunningCheck />);
          // Look between two requests, once the answer to the earlier one arrived.
          await act(() => vi.advanceTimersByTimeAsync(1_000));
          for (const kind of kinds) {
            await act(() => vi.advanceTimersByTimeAsync(2_000));
            expect({ alert: screen.queryByRole("alert") !== null, kind }).toEqual({
              alert: kind !== "check",
              kind,
            });
          }
          cleanup();
        },
      ),
      { numRuns: 25 },
    );
  });
});
