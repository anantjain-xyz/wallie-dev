// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionSpecificationControl } from "./session-specification";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the clarification answer", () => {
  it("is marked invalid exactly when the answer itself was refused, and always points at the message", async () => {
    await fc.assert(
      fc
        .asyncProperty(
          fc.oneof(
            fc.integer({ max: 2_000, min: 1 }),
            fc.integer({ max: 2_400, min: 2_001 }),
            fc.constantFrom(2_000, 2_001),
          ),
          fc.constantFrom("a", "🙂"),
          fc.constantFrom(409, 429, 500),
          async (length, character, status) => {
            const fetch = vi.fn(async () => Response.json({}, { status }));
            vi.stubGlobal("fetch", fetch);
            render(
              <SessionSpecificationControl
                canAnswer
                onAccepted={() => {}}
                refresh={async () => {}}
                sessionId={id(1)}
                view={{
                  clarification: {
                    artifactId: id(2),
                    artifactVersion: 1,
                    executionExhausted: false,
                    id: id(3),
                    question: "Which plan?",
                    reviewRevision: 1,
                    status: "pending",
                  },
                  key: "view",
                  reviewable: true,
                  status: "ready",
                }}
              />,
            );
            const field = screen.getByLabelText("Your answer");
            expect(field.getAttribute("aria-invalid")).toBeNull();
            fireEvent.change(field, { target: { value: character.repeat(length) } });
            await act(async () => void fireEvent.submit(field));
            const refused = length > 2_000;
            expect(fetch).toHaveBeenCalledTimes(refused ? 0 : 1);
            expect(field.getAttribute("aria-invalid")).toBe(refused ? "true" : null);
            expect(field.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
          },
        )
        .afterEach(cleanup),
      { examples: [[2_001, "a", 500]], numRuns: 20 },
    );
  });
});
