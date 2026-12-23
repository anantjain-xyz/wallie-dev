import { describe, expect, it } from "vitest";

import type { CandidateSmokeTest } from "@/lib/factory-definitions/candidate-smoke-contracts";

import { SANDBOX_CHECK_REASON, publishBadge, publishReadiness } from "./publish-readiness";

const capabilityReason =
  "A current capability check is required for this repository, sandbox, and agent.";
const receipt = (
  status: CandidateSmokeTest["status"],
  overrides: Partial<CandidateSmokeTest> = {},
): CandidateSmokeTest => ({
  id: "98f67536-6ede-456b-807e-7dafebf8f1df",
  target: { kind: "draft", id: "bc350948-d9f1-45d6-a175-a22769baf461" },
  definitionDigest: "b".repeat(64),
  baseActivationNumber: 2,
  policyVersion: 1,
  status,
  createdAt: "2026-12-23T18:07:00Z",
  finishedAt: status === "running" ? null : "2026-12-23T18:08:00Z",
  evidence: null,
  error: null,
  ...overrides,
});

type Input = Parameters<typeof publishReadiness>[0];
const base: Input = {
  writeRecovery: false,
  conflict: false,
  dirty: false,
  busy: false,
  sandboxCurrent: true,
  activationNumber: 2,
  tests: {
    eligible: false,
    eligibility: {
      eligible: false,
      reason: "A current passing smoke test is required for the exact factory candidate.",
      activationNumber: 2,
      canTest: true,
      blocker: "test",
    },
    tests: [],
    pending: null,
    loading: false,
    error: null,
  },
};
const withTests = (tests: Partial<Input["tests"]>, input: Partial<Input> = {}) =>
  publishReadiness({ ...base, ...input, tests: { ...base.tests, ...tests } });

describe("publishReadiness", () => {
  it("names a missing sandbox check as the blocker and links to it, not to a test", () => {
    const result = withTests({
      eligibility: {
        eligible: false,
        reason: capabilityReason,
        activationNumber: 2,
        canTest: false,
        blocker: "prerequisite",
      },
      // An older Blocked receipt stays in history but isn't this draft's status.
      tests: [receipt("blocked", { error: capabilityReason })],
    });
    expect(result).toMatchObject({
      state: "blocked",
      reason: capabilityReason,
      recovery: { href: "#capability-check", label: "Go to sandbox check" },
    });
    expect(publishBadge(result.state)).toEqual({ tone: "neutral", text: "Blocked" });
  });

  it("falls back to the page's sandbox check when the database doesn't name a blocker", () => {
    const eligibility = { eligible: false, reason: capabilityReason, activationNumber: 2 };
    expect(withTests({ eligibility }, { sandboxCurrent: false })).toMatchObject({
      state: "blocked",
      reason: SANDBOX_CHECK_REASON,
      recovery: { href: "#capability-check" },
    });
    expect(withTests({ eligibility }, { sandboxCurrent: true }).state).toBe("needs-test");
  });

  it("trusts the database over a stale local sandbox check", () => {
    expect(withTests({}, { sandboxCurrent: false }).state).toBe("needs-test");
    expect(
      withTests(
        {
          eligible: true,
          eligibility: { eligible: true, reason: null, activationNumber: 2, blocker: null },
          tests: [receipt("passed")],
        },
        { sandboxCurrent: false },
      ).state,
    ).toBe("ready");
  });

  it("offers a test only when a passing receipt is all that's missing", () => {
    const result = withTests({});
    expect(result).toMatchObject({ state: "needs-test", recovery: null });
    expect(publishBadge(result.state)).toEqual({ tone: "warning", text: "Needs test" });
    expect(withTests({ tests: [receipt("canceled")] }).state).toBe("needs-test");
    // An old Blocked receipt was a missing prerequisite, not a test result.
    expect(withTests({ tests: [receipt("blocked", { error: capabilityReason })] })).toMatchObject({
      state: "needs-test",
      reason: "This saved draft needs a passing configuration test.",
    });
  });

  it("shows a running or requested test as testing", () => {
    expect(withTests({ pending: "start" }).state).toBe("testing");
    const running = withTests({ tests: [receipt("running")] });
    expect(running).toMatchObject({ state: "testing", reason: "Testing configuration…" });
    expect(publishBadge(running.state)).toEqual({ tone: "neutral", text: "Testing" });
  });

  it("explains a failed test from its error or evidence reason", () => {
    expect(withTests({ tests: [receipt("failed", { error: "Stage 2 failed." })] })).toMatchObject({
      state: "failed",
      reason: "The last configuration test failed. Stage 2 failed.",
    });
    const timeout = withTests({
      tests: [receipt("failed", { evidence: { reason: "timeout" } })],
    });
    expect(timeout.reason).toBe(
      "The last configuration test failed. The test exceeded its time limit.",
    );
    expect(publishBadge(timeout.state)).toEqual({ tone: "issue", text: "Test failed" });
    // Receipts from another release don't count.
    expect(withTests({ tests: [receipt("failed", { baseActivationNumber: 1 })] }).state).toBe(
      "needs-test",
    );
  });

  it("is ready only when the database confirms a passing receipt", () => {
    const result = withTests({
      eligible: true,
      eligibility: { eligible: true, reason: null, activationNumber: 2, blocker: null },
      tests: [receipt("passed")],
    });
    expect(result).toMatchObject({ state: "ready", reason: null, recovery: null });
    expect(publishBadge(result.state)).toEqual({ tone: "success", text: "Ready" });
  });

  it("points candidate problems and editor state at the place to fix them", () => {
    expect(
      withTests({
        eligibility: {
          eligible: false,
          reason: "A newer draft is available. Reload the definition before publishing.",
          activationNumber: 2,
          canTest: false,
          blocker: "candidate",
        },
      }),
    ).toMatchObject({ state: "blocked", recovery: { href: "#definition-edit-controls" } });
    expect(
      withTests({ eligibility: { eligible: false, reason: null, activationNumber: 3 } }),
    ).toMatchObject({ state: "blocked", reason: expect.stringMatching(/revision changed/) });
    expect(publishReadiness({ ...base, writeRecovery: true }).recovery?.href).toBe(
      "#definition-write-status",
    );
    expect(publishReadiness({ ...base, conflict: true }).recovery?.href).toBe("#draft-conflict");
    expect(publishReadiness({ ...base, dirty: true }).recovery?.href).toBe(
      "#definition-edit-controls",
    );
  });

  it("waits while loading and reports a failed status read", () => {
    expect(withTests({ loading: true, eligibility: null }).state).toBe("checking");
    expect(publishReadiness({ ...base, busy: true }).state).toBe("checking");
    expect(withTests({ error: "Could not load configuration tests." })).toMatchObject({
      state: "unavailable",
      reason: "Could not load configuration tests.",
    });
    expect(publishBadge("checking")).toBeUndefined();
  });
});
