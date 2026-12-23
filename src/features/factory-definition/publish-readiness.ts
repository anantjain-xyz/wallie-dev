import type {
  CandidateSmokeEligibility,
  CandidateSmokeTest,
} from "@/lib/factory-definitions/candidate-smoke-contracts";

/**
 * Where the saved draft stands on its way to publication. Publish is the one
 * place that says why a draft can't be published yet and offers the next step.
 */
export type PublishReadinessState =
  /** Still loading, or another editor action is running. */
  | "checking"
  /** Test status couldn't be loaded. */
  | "unavailable"
  /** Something other than a configuration test has to be fixed first. */
  | "blocked"
  /** Everything else is in place; the draft needs a passing configuration test. */
  | "needs-test"
  | "testing"
  | "failed"
  | "ready";

export type PublishRecovery = { href: string; label: string };

export type PublishReadiness = {
  state: PublishReadinessState;
  reason: string | null;
  recovery: PublishRecovery | null;
  /** The latest configuration test for this draft and release, when there is one. */
  latest?: CandidateSmokeTest;
};

export const SANDBOX_CHECK_REASON =
  "Run the sandbox check for this draft’s repository, sandbox, and agent.";

const sandboxCheck: PublishRecovery = { href: "#capability-check", label: "Go to sandbox check" };
const draftActions: PublishRecovery = {
  href: "#definition-edit-controls",
  label: "Go to draft actions",
};

/** Why a finished configuration test didn't pass, from its error or evidence reason. */
export const testEvidenceReasons: Record<string, string> = {
  canceled: "The test was canceled.",
  cleanup_failed: "Sandbox cleanup could not be confirmed.",
  fixture_failed: "The test fixture failed during handoff.",
  invalid_prompt: "A stage prompt could not be rendered.",
  node_unavailable: "The sandbox needs Node.js 22 or later to run this test.",
  profile_mismatch: "The sandbox profile differs from the saved definition.",
  sandbox_unavailable: "The sandbox could not start.",
  timeout: "The test exceeded its time limit.",
};

const failedLabel: Partial<Record<CandidateSmokeTest["status"], string>> = {
  failed: "failed",
  unsupported: "couldn’t run in this sandbox",
};

function failureReason(test: CandidateSmokeTest) {
  const detail =
    test.error ?? (test.evidence?.reason ? testEvidenceReasons[test.evidence.reason] : undefined);
  const summary = `The last configuration test ${failedLabel[test.status] ?? "didn’t pass"}.`;
  return detail ? `${summary} ${detail}` : summary;
}

export function publishReadiness({
  writeRecovery,
  conflict,
  dirty,
  busy,
  sandboxCurrent,
  activationNumber,
  tests,
}: {
  writeRecovery: boolean;
  /** The definition changed elsewhere, or this edit is based on an older one. */
  conflict: boolean;
  dirty: boolean;
  busy: boolean;
  /**
   * Whether the saved draft's sandbox check is current; null while it loads.
   * Used only when the eligibility read doesn't name the blocking gate.
   */
  sandboxCurrent: boolean | null;
  activationNumber: number;
  tests: {
    eligible: boolean;
    eligibility: CandidateSmokeEligibility | null;
    tests: readonly CandidateSmokeTest[];
    pending: "start" | "cancel" | null;
    loading: boolean;
    error: string | null;
  };
}): PublishReadiness {
  if (writeRecovery) {
    return {
      state: "blocked",
      reason: "Check the last change before publishing.",
      recovery: { href: "#definition-write-status", label: "Go to change status" },
    };
  }
  if (conflict) {
    return {
      state: "blocked",
      reason: "Review the latest definition before publishing.",
      recovery: { href: "#draft-conflict", label: "Review the conflict" },
    };
  }
  if (dirty) {
    return {
      state: "blocked",
      reason: "Save your edits, then test the new draft before publishing.",
      recovery: draftActions,
    };
  }
  if (busy) {
    return { state: "checking", reason: "Wait for the current action to finish.", recovery: null };
  }
  const latest = tests.tests.find(
    ({ baseActivationNumber }) => baseActivationNumber === activationNumber,
  );
  if (tests.pending === "start") {
    return { state: "testing", reason: "Requesting a configuration test…", recovery: null, latest };
  }
  if (latest?.status === "running" || tests.pending === "cancel") {
    return { state: "testing", reason: "Testing configuration…", recovery: null, latest };
  }
  if (tests.error) {
    return { state: "unavailable", reason: tests.error, recovery: null, latest };
  }
  const { eligibility } = tests;
  if (tests.loading || !eligibility) {
    return {
      state: "checking",
      reason: "Checking the saved draft’s test status.",
      recovery: null,
      latest,
    };
  }
  if (eligibility.activationNumber !== activationNumber) {
    return {
      state: "blocked",
      reason: "The active factory revision changed. Reload the definition before publishing.",
      recovery: draftActions,
      latest,
    };
  }
  if (tests.eligible) return { state: "ready", reason: null, recovery: null, latest };
  // The database names the blocking gate. Without it (an older database), fall
  // back to the sandbox check this page shows.
  if (eligibility.blocker === undefined && sandboxCurrent === false) {
    return { state: "blocked", reason: SANDBOX_CHECK_REASON, recovery: sandboxCheck, latest };
  }
  if (eligibility.blocker === "prerequisite") {
    return {
      state: "blocked",
      reason: eligibility.reason ?? SANDBOX_CHECK_REASON,
      recovery: sandboxCheck,
      latest,
    };
  }
  if (eligibility.blocker === "candidate" || eligibility.canTest === false) {
    return {
      state: "blocked",
      reason: eligibility.reason ?? "This saved draft can’t be published.",
      recovery: draftActions,
      latest,
    };
  }
  // A blocked receipt records a prerequisite that was missing when the test was
  // requested. The database now says only a test is missing, so it isn't a result.
  if (latest?.status === "failed" || latest?.status === "unsupported") {
    return { state: "failed", reason: failureReason(latest), recovery: null, latest };
  }
  return {
    state: "needs-test",
    reason: "This saved draft needs a passing configuration test.",
    recovery: null,
    latest,
  };
}

/** The outline badge for Publish. */
export function publishBadge(
  state: PublishReadinessState,
): { tone: "success" | "neutral" | "issue" | "warning"; text: string } | undefined {
  switch (state) {
    case "ready":
      return { tone: "success", text: "Ready" };
    case "testing":
      return { tone: "neutral", text: "Testing" };
    case "failed":
      return { tone: "issue", text: "Test failed" };
    case "needs-test":
      return { tone: "warning", text: "Needs test" };
    case "blocked":
      return { tone: "neutral", text: "Blocked" };
    default:
      return undefined;
  }
}
