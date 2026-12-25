import fc from "fast-check";
import { expect, it } from "vitest";

import type { CandidateSmokeTest } from "@/lib/factory-definitions/candidate-smoke-contracts";

import { publishReadiness } from "./publish-readiness";

type Input = Parameters<typeof publishReadiness>[0];

const activationNumber = 2;
const receipt = fc.record({
  status: fc.constantFrom<CandidateSmokeTest["status"]>(
    "running",
    "passed",
    "failed",
    "blocked",
    "unsupported",
    "canceled",
  ),
  baseActivationNumber: fc.constantFrom(1, activationNumber, activationNumber),
  error: fc.constantFrom(null, "The isolated command failed."),
});
const toTest = (fields: Pick<CandidateSmokeTest, "status" | "baseActivationNumber" | "error">) => ({
  id: "98f67536-6ede-456b-807e-7dafebf8f1df",
  target: { kind: "draft" as const, id: "bc350948-d9f1-45d6-a175-a22769baf461" },
  definitionDigest: "b".repeat(64),
  policyVersion: 1 as const,
  createdAt: "2026-12-23T18:07:00Z",
  finishedAt: fields.status === "running" ? null : "2026-12-23T18:08:00Z",
  evidence: null,
  ...fields,
});

const rarely = fc.oneof(
  { arbitrary: fc.constant(false), weight: 6 },
  { arbitrary: fc.constant(true), weight: 1 },
);
// The answers read_factory_candidate_activation_eligibility gives.
const blocker = fc.constantFrom("test", "test", "prerequisite", "candidate", null);
const input = fc
  .record({
    writeRecovery: rarely,
    conflict: rarely,
    dirty: rarely,
    busy: rarely,
    sandboxCurrent: fc.constantFrom(true, false, null),
    loading: rarely,
    error: rarely,
    pending: rarely,
    blocker,
    receipts: fc.array(receipt, { maxLength: 3 }),
  })
  .map(({ blocker, error, loading, pending, receipts, ...editor }): Input => {
    const eligible = blocker === null;
    return {
      ...editor,
      activationNumber,
      tests: {
        eligible,
        eligibility: {
          activationNumber,
          blocker,
          canTest: eligible || blocker === "test",
          eligible,
          reason: eligible ? null : `Blocked by the ${blocker}.`,
        },
        error: error ? "Tests are unavailable." : null,
        loading,
        pending: pending ? "start" : null,
        tests: receipts.map(toTest),
      },
    };
  });

// Fix: 09f588a6 (#1328)
it("never reads a blocked receipt as a test result, and offers a test only when the database says one can run", () => {
  fc.assert(
    fc.property(input, fc.constantFrom(null, "No sandbox check."), (given, error) => {
      const { state, reason } = publishReadiness(given);
      if (state === "needs-test" || state === "failed") {
        expect(given.tests.eligibility?.blocker).toBe("test");
      }

      const withReceipts = (tests: Input["tests"]["tests"]) => {
        const read = publishReadiness({ ...given, tests: { ...given.tests, tests } });
        return { state: read.state, reason: read.reason };
      };
      const blocked = toTest({ status: "blocked", baseActivationNumber: activationNumber, error });
      expect(withReceipts([blocked])).toEqual(withReceipts([]));

      if (state === "failed") {
        const latest = given.tests.tests.find(
          (test) => test.baseActivationNumber === activationNumber,
        );
        expect(["failed", "unsupported"]).toContain(latest?.status);
        expect(reason).toContain("The last configuration test");
      }
    }),
    { numRuns: 500 },
  );
});
