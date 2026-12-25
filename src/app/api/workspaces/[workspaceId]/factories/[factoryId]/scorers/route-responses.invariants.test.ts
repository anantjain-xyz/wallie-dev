import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { scorerWriteFailure } from "./route-responses";

const IDENTIFIER_USED = "23505";
const REVISION_CHANGED = "PT409";

async function answer(error: unknown) {
  const response = scorerWriteFailure(error);
  const body = (await response.json()) as { code?: string; error: string };
  return { ...body, status: response.status };
}

describe("scorer write failures", () => {
  // Fix: 5a20a509 (#829)
  it("tells a used identifier from a stale revision, and calls no other database error either", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constantFrom(IDENTIFIER_USED, REVISION_CHANGED),
          // P0011 is the other 409.
          fc.constantFrom("P0011", "42501", "P0002", "22023", "toString"),
          fc.string(),
        ),
        fc.string(),
        async (code, message) => {
          const failure = await answer({ code, message });
          expect(failure.code).toBe(
            code === IDENTIFIER_USED
              ? "identifier_in_use"
              : code === REVISION_CHANGED
                ? "stale_revision"
                : undefined,
          );
          if (failure.code) {
            expect(failure.status).toBe(409);
            expect(failure.error).not.toBe((await answer({ code: "XX000", message })).error);
          }
        },
      ),
    );
  });
});
