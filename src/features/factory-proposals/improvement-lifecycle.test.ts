import { describe, expect, it } from "vitest";

import type { FactoryImprovementAdoption } from "@/lib/factory-proposals/adoption-contracts";
import type { FactoryImprovementOutcomes } from "@/lib/factory-proposals/outcome-contracts";
import type { FactoryImprovementPublication } from "@/lib/factory-proposals/publication-contracts";
import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";

import {
  adoptionCommand,
  improvementLifecycle,
  improvementListVerdict,
  type LifecycleInput,
  listedProposalStatus,
  outcomeState,
  pullRequestLink,
  qualificationReason,
  qualificationState,
} from "./improvement-lifecycle";

const id = (slot: number) => `63900000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const base = { activationNumber: 4, revisionId: id(1), digest: "a".repeat(64) };

function validation(
  status: FactoryImprovementValidationReceipt["status"],
  options: { pending?: boolean; reasons?: string[] } = {},
) {
  const comparison = {
    status: status === "stale" ? "inconclusive" : status,
    scheduleState: "active",
    reasons: options.pending ? ["pending_work"] : [],
    resolvedPairs: options.pending ? 3 : 8,
    plannedPairs: 8,
  };
  return {
    status,
    reasons: options.reasons ?? [],
    targeted: comparison,
    holdout: comparison,
  } as unknown as FactoryImprovementValidationReceipt;
}

function publication(
  overrides: Partial<FactoryImprovementPublication> = {},
): FactoryImprovementPublication {
  return {
    id: id(2),
    base,
    candidate: { revisionId: id(3), digest: "b".repeat(64) },
    headCommitSha: "c".repeat(40),
    current: true,
    pullRequest: {
      number: 17,
      url: "https://github.com/fixture/repo/pull/17",
      state: "merged",
    },
    ...overrides,
  } as FactoryImprovementPublication;
}

const adoption = {
  createdAt: "2026-11-02T10:00:00Z",
  adopted: { activationNumber: 5 },
  baseline: { activationNumber: 4 },
} as unknown as FactoryImprovementAdoption;

function cohort(approved: number, exhausted: number, rateBps: number | null) {
  return {
    admittedSessions: approved + exhausted,
    approvedSessions: approved,
    exhaustedSessions: exhausted,
    approvalRateBps: rateBps,
  };
}

function outcomes(overrides: Partial<FactoryImprovementOutcomes> = {}): FactoryImprovementOutcomes {
  return {
    status: "observed",
    reasons: [],
    minimumCompleted: 10,
    baseline: cohort(6, 4, 6000),
    candidate: cohort(8, 2, 8000),
    restore: { eligible: false, receipt: null },
    ...overrides,
  } as unknown as FactoryImprovementOutcomes;
}

function input(overrides: Partial<LifecycleInput> = {}): LifecycleInput {
  return {
    proposal: {
      status: "compiled",
      baseCurrent: true,
      baseActivationNumber: base.activationNumber,
      revisionNumber: 2,
      edits: 1,
    },
    latestRevisionNumber: 2,
    historical: false,
    disposition: "open",
    factoryActive: true,
    canManage: true,
    workspaceOperator: true,
    hasFailureGroup: true,
    evidence: { support: 3, minimum: 3 },
    validation: validation("qualified"),
    publication: publication(),
    adoption: null,
    outcomes: null,
    activeRelease: base,
    canAdopt: true,
    ...overrides,
  };
}

type PartialComparison = Partial<FactoryImprovementValidationReceipt["targeted"]>;

/** A receipt still marked inconclusive, built from its two comparisons. */
function inconclusive(
  targeted: PartialComparison,
  holdout: PartialComparison,
  reasons: string[] = [],
) {
  const value = validation("inconclusive");
  value.targeted = { ...value.targeted, ...targeted };
  value.holdout = { ...value.holdout, ...holdout };
  // The database lists every comparison's reasons on the receipt too.
  value.reasons = [...reasons, ...value.targeted.reasons, ...value.holdout.reasons];
  return value;
}

const unfinished: PartialComparison = {
  status: "inconclusive",
  resolvedPairs: 3,
  reasons: ["insufficient_independent_tasks", "insufficient_coverage", "pending_work"],
};
const paused: PartialComparison = { ...unfinished, scheduleState: "paused" };
const qualified: PartialComparison = { status: "qualified", reasons: [] };

describe("qualification state", () => {
  it("keeps missing, unreadable and pending receipts distinct", () => {
    expect(qualificationState(null)).toBe("not-run");
    expect(qualificationState(undefined)).toBe("unavailable");
    expect(qualificationState(validation("inconclusive", { pending: true }))).toBe("active");
    expect(qualificationState(validation("inconclusive"))).toBe("inconclusive");
    expect(qualificationState(validation("stale"))).toBe("stale");
  });

  it.each([
    ["both comparisons are paused", paused, paused],
    ["one is paused and the other still runs", unfinished, paused],
    ["one is paused and the other qualified", qualified, paused],
  ])("is paused when %s", (_, targeted, holdout) => {
    expect(qualificationState(inconclusive(targeted, holdout))).toBe("paused");
  });

  it.each([
    [
      "the finished comparison showed no improvement",
      inconclusive({ status: "inconclusive", reasons: ["no_observed_improvement"] }, paused),
      "the targeted comparison didn’t show an improvement",
    ],
    [
      "the other comparison was canceled",
      inconclusive(
        { ...unfinished, scheduleState: "canceled", reasons: ["schedule_canceled"] },
        paused,
      ),
      "a comparison schedule was canceled",
    ],
    [
      "the diagnosis evidence is gone",
      inconclusive(paused, paused, ["diagnosis_evidence_unavailable"]),
      "the source diagnosis evidence is no longer available",
    ],
  ])("stays inconclusive with paused trials when %s", (_, receipt, reason) => {
    expect(qualificationState(receipt)).toBe("inconclusive");
    expect(qualificationReason(receipt)).toBe(reason);
  });

  it("names the first known reason and nothing for unknown codes", () => {
    expect(qualificationReason(validation("failed", { reasons: ["cost_regression"] }))).toBe(
      "the candidate’s mean cost rose more than allowed",
    );
    expect(qualificationReason(validation("failed", { reasons: ["something_new"] }))).toBeNull();
  });
});

describe("adoption command", () => {
  const args = {
    activeRelease: base,
    adoption: null,
    blocked: false,
    publication: publication(),
    workspaceOperator: true,
  };

  it("pins the publication, release and head commit", () => {
    expect(adoptionCommand(args)).toEqual({
      publicationId: id(2),
      expectedActivationNumber: 4,
      candidateDigest: "b".repeat(64),
      headCommitSha: "c".repeat(40),
    });
  });

  it.each([
    ["the viewer is not an operator", { workspaceOperator: false }],
    ["the revision is blocked", { blocked: true }],
    ["adoption could not be read", { adoption: undefined }],
    ["the active release moved", { activeRelease: { ...base, activationNumber: 5 } }],
    ["the publication is outdated", { publication: publication({ current: false }) }],
    [
      "the pull request link is not GitHub",
      {
        publication: publication({
          pullRequest: { number: 17, url: "https://example.com/pull/17", state: "merged" },
        }),
      },
    ],
  ])("is withheld when %s", (_, override) => {
    expect(adoptionCommand({ ...args, ...override })).toBeNull();
  });

  it("only accepts the recorded pull request number", () => {
    expect(pullRequestLink(17, "https://github.com/fixture/repo/pull/17")).not.toBeNull();
    expect(pullRequestLink(17, "https://github.com/fixture/repo/pull/18")).toBeNull();
  });
});

describe("improvement lifecycle", () => {
  it("offers adoption once qualified and merged", () => {
    const lifecycle = improvementLifecycle(input());
    expect(lifecycle.status.label).toBe("Ready to adopt");
    expect(lifecycle.verdict.action).toEqual({ kind: "adopt" });
    expect(lifecycle.currentStep).toBe(4);
    expect(lifecycle.steps.filter(({ state }) => state === "current")).toHaveLength(1);
  });

  it("points non-operators at an operator instead of the adopt button", () => {
    const lifecycle = improvementLifecycle(input({ canAdopt: false, workspaceOperator: false }));
    expect(lifecycle.verdict.action).toBeUndefined();
    expect(lifecycle.verdict.detail).toContain("workspace owner or admin");
  });

  it.each([
    [{ validation: null }, "run-qualification", 3],
    [{ publication: null }, "publish", 4],
    [{ publication: publication({ pullRequest: null }) }, "publish", 4],
    [
      {
        publication: publication({
          pullRequest: {
            number: 17,
            url: "https://github.com/fixture/repo/pull/17",
            state: "open",
          },
        }),
      },
      "pull-request",
      4,
    ],
  ] as const)("asks for the next step %#", (override, action, step) => {
    const lifecycle = improvementLifecycle(input(override));
    expect(lifecycle.verdict.action?.kind).toBe(action);
    expect(lifecycle.currentStep).toBe(step);
  });

  it("shows qualifying progress without an action", () => {
    const lifecycle = improvementLifecycle(
      input({ validation: validation("inconclusive", { pending: true }) }),
    );
    expect(lifecycle.verdict.headline).toBe("Qualifying: 6 of 16 benchmark pairs resolved.");
    expect(lifecycle.verdict.action).toBeUndefined();
  });

  it("asks a manager to resume paused trials instead of dismissing the proposal", () => {
    const lifecycle = improvementLifecycle(input({ validation: inconclusive(paused, paused) }));
    expect(lifecycle.status.label).toBe("Qualification paused");
    expect(lifecycle.verdict.headline).toBe(
      "Qualification is paused: 6 of 16 benchmark pairs resolved.",
    );
    expect(lifecycle.verdict.detail).toContain("resume");
    expect(lifecycle.verdict.action).toBeUndefined();
    expect(lifecycle.steps[2]).toMatchObject({ caption: "Paused", state: "current" });
  });

  it("does not reveal manager-only records to readers", () => {
    const lifecycle = improvementLifecycle(input({ canManage: false }));
    expect(lifecycle.status.label).toBe("Open");
    expect(lifecycle.verdict.action).toBeUndefined();
    expect(lifecycle.steps[2]?.caption).toBe("Visible to factory managers");
  });

  it.each([
    [{ historical: true, latestRevisionNumber: 3 }, "Earlier revision"],
    [{ disposition: "dismissed" as const }, "Dismissed"],
    [{ baseCurrent: false }, "Release changed since proposal"],
    [{ factoryActive: false }, "Factory archived"],
    [{ status: "invalid" as const }, "Invalid candidate"],
  ])("stops the track when %o", (override, label) => {
    const { baseCurrent, status, ...rest } = override as Partial<LifecycleInput> & {
      baseCurrent?: boolean;
      status?: "invalid";
    };
    const value = input(rest);
    value.proposal = {
      ...value.proposal,
      ...(baseCurrent === undefined ? {} : { baseCurrent }),
      ...(status ? { status } : {}),
    };
    const lifecycle = improvementLifecycle(value);
    expect(lifecycle.status.label).toBe(label);
    expect(lifecycle.verdict.action?.kind).not.toBe("adopt");
  });

  it("reports the outcome once adopted", () => {
    const lifecycle = improvementLifecycle(input({ adoption, outcomes: outcomes() }));
    expect(lifecycle.adopted).toBe(true);
    expect(lifecycle.status.label).toBe("No degradation observed");
    expect(lifecycle.verdict.headline).toBe(
      "Approval rate went from 60% to 80% after adoption, with no degradation observed.",
    );
    expect(lifecycle.verdict.action).toEqual({ kind: "failure-group" });
    expect(lifecycle.currentStep).toBe(5);
  });

  it("offers rollback only to operators when degraded and eligible", () => {
    const degraded = outcomes({ status: "degraded", restore: { eligible: true, receipt: null } });
    expect(improvementLifecycle(input({ adoption, outcomes: degraded })).verdict.action).toEqual({
      kind: "rollback",
    });
  });

  it.each([
    [{ workspaceOperator: false }, "A workspace owner or admin can review rollback."],
    [{ factoryActive: false }, "Rollback is unavailable for an archived factory."],
    [{}, /is no longer current/],
  ])("says why a degraded release can't be rolled back (%o)", (viewer, detail) => {
    // The server reports a restore as ineligible in all of these cases.
    const degraded = outcomes({ status: "degraded", restore: { eligible: false, receipt: null } });
    const { verdict } = improvementLifecycle(input({ adoption, outcomes: degraded, ...viewer }));
    expect(verdict.action).toBeUndefined();
    expect(verdict.detail).toMatch(detail);
  });

  it("separates measuring from inconclusive outcomes", () => {
    expect(
      outcomeState(
        outcomes({ status: "inconclusive", reasons: ["insufficient_completed_sessions"] }),
      ),
    ).toBe("measuring");
    expect(
      outcomeState(outcomes({ status: "inconclusive", reasons: ["incomplete_outcome_coverage"] })),
    ).toBe("inconclusive");
  });

  it("treats a newer active release as a changed base even when the flag is stale", () => {
    const lifecycle = improvementLifecycle(
      input({ validation: null, activeRelease: { ...base, activationNumber: 5 } }),
    );
    expect(lifecycle.status.label).toBe("Release changed since proposal");
    expect(lifecycle.verdict.action?.kind).not.toBe("run-qualification");
    // An unreadable active release falls back to the stored flag.
    expect(
      improvementLifecycle(input({ validation: null, activeRelease: undefined })).verdict.action
        ?.kind,
    ).toBe("run-qualification");
  });

  it("does not offer a retry for an outdated attempt without a pull request", () => {
    const lifecycle = improvementLifecycle(
      input({ publication: publication({ current: false, pullRequest: null }) }),
    );
    expect(lifecycle.status.label).toBe("Pull request outdated");
    expect(lifecycle.verdict.action).toBeUndefined();
    expect(lifecycle.verdict.headline).not.toMatch(/#\d/);
    // Wallie knows only what it recorded: GitHub may hold a draft it never acknowledged.
    expect(lifecycle.verdict.detail).toMatch(/no pull request recorded/);
  });

  it("tells an operator why adoption is withheld", () => {
    const lifecycle = improvementLifecycle(input({ canAdopt: false, adoption: undefined }));
    expect(lifecycle.verdict.detail).toBe(
      "The adoption record could not be loaded. Reload to retry.",
    );
  });

  it("describes a restore as a past event", () => {
    const restored = outcomes({
      restore: {
        eligible: false,
        receipt: {
          activationNumber: 6,
          previousActivationNumber: 5,
          targetActivationNumber: 4,
          targetRevisionId: id(1),
          restoredMode: "reviewed",
          createdAt: "2026-11-20T00:00:00Z",
        },
      },
    });
    const { verdict } = improvementLifecycle(input({ adoption, outcomes: restored }));
    expect(verdict.detail).not.toMatch(/use the baseline configuration again/);
  });
});

describe("list verdict", () => {
  const proposal = (slot: number, overrides = {}) => ({
    proposalId: id(10 + slot),
    revisionId: id(20 + slot),
    rationale: `Fixture proposal ${slot}`,
    createdAt: "2026-11-01T00:00:00Z",
    status: "compiled" as const,
    baseCurrent: true,
    disposition: "open" as const,
    ...overrides,
  });

  it("does not count proposals from an incomplete page", () => {
    const verdict = improvementListVerdict({
      complete: false,
      forGroup: false,
      proposals: [proposal(1), proposal(2)],
    });
    expect(verdict?.count).toBeUndefined();
    expect(verdict?.headline).toContain("Fixture proposal 1");
  });

  it("counts active proposals and names the blocking facts", () => {
    const verdict = improvementListVerdict({
      complete: true,
      forGroup: false,
      proposals: [
        proposal(1, { status: "invalid" }),
        proposal(2, { baseCurrent: false }),
        proposal(3, { disposition: "dismissed" }),
      ],
    });
    expect(verdict?.count).toBe(2);
    expect(verdict?.headline).toBe("2 proposals are still in discussion.");
    expect(verdict?.detail).toContain("1 has an invalid candidate");
  });

  it("says when every proposal was dismissed and when none exist", () => {
    expect(
      improvementListVerdict({
        complete: true,
        forGroup: true,
        proposals: [proposal(1, { disposition: "dismissed" })],
      })?.headline,
    ).toBe("The only proposal for this failure group was dismissed.");
    expect(improvementListVerdict({ complete: true, forGroup: false, proposals: [] })).toBeNull();
  });

  it("puts the blocking fact before the discussion state", () => {
    expect(
      listedProposalStatus({ status: "invalid", baseCurrent: true, disposition: "open" }).map(
        ({ label }) => label,
      ),
    ).toEqual(["Invalid candidate", "Open"]);
  });
});
