import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { MAX_WORKER_JOB_TIMEOUT_MS } from "@/env/worker";

import { validationPlanSchema } from "./contracts";

describe("validationPlanSchema", () => {
  // Fix: 8a36b309 (#1043). supabase/tests/validation_plan_invariants.sql checks the database side.
  it("accepts a command timeout if and only if it is a whole number of seconds from 1 to the longest worker attempt", () => {
    const longest = MAX_WORKER_JOB_TIMEOUT_MS / 1000;
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ max: longest, min: 1 }),
          fc.integer({ max: 2, min: -2 }),
          fc.integer({ max: longest + 2, min: longest - 2 }),
          fc.integer(),
          fc.double(),
        ),
        fc.nat({ max: 3 }),
        (timeoutSeconds, before) => {
          const commands = Array.from({ length: before + 1 }, (_, index) => ({
            command: "pnpm test",
            key: `check-${index}`,
            reports: [],
            timeoutSeconds: index === before ? timeoutSeconds : 60,
          }));
          expect(validationPlanSchema.safeParse({ commands, version: 1 }).success).toBe(
            Number.isInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= longest,
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});
