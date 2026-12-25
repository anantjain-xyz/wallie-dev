// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useApiAction } from "@/features/settings/use-api-action";

afterEach(cleanup);

type Outcome = "ok" | "refused" | "unreachable";

describe("useApiAction", () => {
  // Fix: 07fec74d (#267)
  it("sends one request for any burst of activations until it is answered, and one again for the next burst", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            // Activations before React can render the pending state, then after it has.
            late: fc.nat({ max: 3 }),
            outcome: fc.constantFrom<Outcome>("ok", "refused", "unreachable"),
            sameFrame: fc.integer({ max: 5, min: 1 }),
          }),
          { maxLength: 4, minLength: 1 },
        ),
        async (bursts) => {
          let answer: (outcome: Outcome) => void = () => {};
          const call = vi.fn<(id: string) => Promise<Response>>(
            () =>
              new Promise<Response>((resolve, reject) => {
                answer = (outcome) => {
                  if (outcome === "unreachable") reject(new TypeError("Failed to fetch"));
                  else resolve(Response.json({ id: 1 }, { status: outcome === "ok" ? 200 : 409 }));
                };
              }),
          );
          cleanup();
          const { result } = renderHook(() =>
            useApiAction<{ id: number }, [string]>({
              call,
              errorText: "Failed.",
              setFlashMessage: vi.fn(),
            }),
          );

          for (const [index, { late, outcome, sameFrame }] of bursts.entries()) {
            const id = `burst-${index}`;
            await act(async () => {
              for (let count = 0; count < sameFrame; count += 1) void result.current.run(id);
            });
            for (let count = 0; count < late; count += 1) {
              await act(async () => void result.current.run(id));
            }
            expect(call.mock.calls).toEqual(
              Array.from({ length: index + 1 }, (_, sent) => [`burst-${sent}`]),
            );
            await act(async () => answer(outcome));
          }
        },
      ),
      { examples: [[[{ late: 0, outcome: "ok", sameFrame: 2 }]]], numRuns: 40 },
    );
  });
});
