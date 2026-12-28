import {
  formatCount,
  formatPercentFromBps,
  formatUtcDay,
  plural,
} from "@/components/insights/format";
import type { StepperStep } from "@/components/insights/lists";
import type { VerdictTone } from "@/components/insights/verdict";
import type { StatusValue } from "@/components/ui/status";
import type {
  FactoryImprovementAdoption,
  FactoryImprovementAdoptionCommand,
} from "@/lib/factory-proposals/adoption-contracts";
import type { FactoryImprovementOutcomes } from "@/lib/factory-proposals/outcome-contracts";
import type { FactoryImprovementPublication } from "@/lib/factory-proposals/publication-contracts";
import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";
import type { ProposalReviewDisposition } from "@/lib/factory-proposals/workbench-contracts";

/**
 * The improvement lifecycle derived from the records Wallie already keeps:
 * proposal revision → validation receipt → publication → adoption → outcomes.
 * Receipts are `null` when the record does not exist and `undefined` when it
 * could not be read (or the viewer may not read it); the two never collapse.
 */

export type StatusLabel = { label: string; value: StatusValue };

export const improvementReviewStates = {
  open: { value: "awaiting_review", label: "Open" },
  investigate: { value: "needs_attention", label: "Investigating" },
  revise: { value: "rejected", label: "Revision requested" },
  dismissed: { value: "archived", label: "Dismissed" },
} satisfies Record<ProposalReviewDisposition, StatusLabel>;

export type QualificationState =
  | "active"
  | "failed"
  | "inconclusive"
  | "not-run"
  | "paused"
  | "qualified"
  | "stale"
  | "unavailable";

export const qualificationStates = {
  "not-run": { label: "Not run", value: "not_started" },
  unavailable: { label: "Unavailable", value: "blocked" },
  active: { label: "Qualifying", value: "running" },
  paused: { label: "Paused", value: "needs_attention" },
  failed: { label: "Failed", value: "failed" },
  inconclusive: { label: "Inconclusive", value: "needs_attention" },
  qualified: { label: "Qualified", value: "complete" },
  stale: { label: "Stale", value: "needs_attention" },
} satisfies Record<QualificationState, StatusLabel>;

type Comparison = FactoryImprovementValidationReceipt["targeted"];

/**
 * One comparison's state. The receipt also says "inconclusive" while trials are
 * unfinished, so those read as active or paused. A canceled schedule never
 * finishes them, so it stays inconclusive.
 */
export function comparisonState(comparison: Comparison) {
  const { reasons, scheduleState, status } = comparison;
  return status === "inconclusive" &&
    reasons.includes("pending_work") &&
    (scheduleState === "active" || scheduleState === "paused")
    ? scheduleState
    : status;
}

export function qualificationState(
  receipt: FactoryImprovementValidationReceipt | null | undefined,
): QualificationState {
  if (receipt === undefined) return "unavailable";
  if (receipt === null) return "not-run";
  if (receipt.status !== "inconclusive") return receipt.status;
  const states = [receipt.targeted, receipt.holdout].map(comparisonState);
  // Resuming only helps while the finished evidence can still qualify.
  if (
    states.includes("paused") &&
    !states.includes("inconclusive") &&
    !receipt.reasons.includes("diagnosis_evidence_unavailable")
  ) {
    return "paused";
  }
  return states.includes("active") ? "active" : "inconclusive";
}

const qualificationReasons: readonly [string, string][] = [
  ["stale_proposal", "a newer proposal revision exists"],
  ["stale_base", "the active release no longer matches the release it was compared with"],
  ["factory_unavailable", "the factory is no longer active"],
  ["diagnosis_evidence_unavailable", "the source diagnosis evidence is no longer available"],
  ["quality_below_floor", "the candidate’s pass rate is below the required minimum"],
  ["quality_regression", "the candidate’s pass rate dropped more than allowed"],
  ["cost_regression", "the candidate’s mean cost rose more than allowed"],
  ["latency_regression", "the candidate’s p95 latency rose more than allowed"],
  ["schedule_canceled", "a comparison schedule was canceled"],
  ["insufficient_independent_tasks", "there aren’t enough independent tasks"],
  ["insufficient_coverage", "the comparisons haven’t reached the required coverage"],
  ["no_observed_improvement", "the targeted comparison didn’t show an improvement"],
];

/**
 * The first recorded reason, as a lower-case clause, or null when none is known.
 * An unfinished comparison's reasons may only mean that its trials are not done,
 * and the receipt repeats them, so they are left out.
 */
export function qualificationReason(receipt: FactoryImprovementValidationReceipt) {
  const comparisons = [receipt.targeted, receipt.holdout];
  const unfinished = comparisons.filter((comparison) =>
    ["active", "paused"].includes(comparisonState(comparison)),
  );
  const reasons = [
    ...receipt.reasons.filter((code) => !unfinished.some((item) => item.reasons.includes(code))),
    ...comparisons.filter((item) => !unfinished.includes(item)).flatMap((item) => item.reasons),
  ];
  return qualificationReasons.find(([code]) => reasons.includes(code))?.[1] ?? null;
}

export function resolvedPairs(receipt: FactoryImprovementValidationReceipt) {
  return {
    resolved: receipt.targeted.resolvedPairs + receipt.holdout.resolvedPairs,
    planned: receipt.targeted.plannedPairs + receipt.holdout.plannedPairs,
  };
}

export type OutcomeState = "degraded" | "inconclusive" | "measuring" | "observed" | "restored";

export const outcomeStates = {
  observed: { label: "No degradation observed", value: "complete" },
  degraded: { label: "Degradation observed", value: "needs_attention" },
  measuring: { label: "Measuring", value: "running" },
  inconclusive: { label: "Inconclusive", value: "needs_attention" },
  restored: { label: "Baseline restored", value: "archived" },
} satisfies Record<OutcomeState, StatusLabel>;

export function outcomeState(outcomes: FactoryImprovementOutcomes): OutcomeState {
  if (outcomes.restore.receipt) return "restored";
  if (outcomes.status !== "inconclusive") return outcomes.status;
  return outcomes.reasons.includes("insufficient_completed_sessions")
    ? "measuring"
    : "inconclusive";
}

export function completedSessions(cohort: FactoryImprovementOutcomes["baseline"]) {
  return cohort.approvedSessions + cohort.exhaustedSessions;
}

/** Fixed-scheme GitHub pull request link, or null when the recorded URL is not one. */
export function pullRequestLink(number: number, url: string) {
  const expected = new RegExp(
    `^https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/${number}$`,
  );
  return expected.test(url) ? { number, url } : null;
}

export type ActiveRelease = { activationNumber: number; revisionId: string; digest: string };

/**
 * The adoption command, when every precondition the adoption route checks is
 * visibly met. The route re-verifies the GitHub approval and merge itself.
 */
export function adoptionCommand({
  activeRelease,
  adoption,
  blocked,
  publication,
  workspaceOperator,
}: {
  activeRelease: ActiveRelease | null | undefined;
  adoption: FactoryImprovementAdoption | null | undefined;
  blocked: boolean;
  publication: FactoryImprovementPublication | null | undefined;
  workspaceOperator: boolean;
}): FactoryImprovementAdoptionCommand | null {
  if (blocked || adoption !== null || !publication?.current || !workspaceOperator) return null;
  const pull = publication.pullRequest
    ? pullRequestLink(publication.pullRequest.number, publication.pullRequest.url)
    : null;
  if (!pull || !publication.headCommitSha || !activeRelease) return null;
  const { base } = publication;
  if (
    activeRelease.activationNumber !== base.activationNumber ||
    activeRelease.revisionId !== base.revisionId ||
    activeRelease.digest !== base.digest
  ) {
    return null;
  }
  return {
    publicationId: publication.id,
    expectedActivationNumber: base.activationNumber,
    candidateDigest: publication.candidate.digest,
    headCommitSha: publication.headCommitSha,
  };
}

export type LifecycleAction =
  | { kind: "adopt" }
  | { kind: "discussion"; label: string }
  | { kind: "failure-group" }
  | { kind: "latest-revision" }
  | { kind: "publish" }
  | { kind: "pull-request"; number: number; url: string }
  | { kind: "rollback" }
  | { kind: "run-qualification" };

export type LifecycleVerdict = {
  tone: VerdictTone;
  headline: string;
  detail?: string;
  action?: LifecycleAction;
};

export type ImprovementLifecycle = {
  status: StatusLabel;
  steps: StepperStep[];
  /** 1-based index of the first step that is not done (5 when all are). */
  currentStep: number;
  verdict: LifecycleVerdict;
  adopted: boolean;
};

export type LifecycleInput = {
  proposal: {
    status: "compiled" | "invalid";
    baseCurrent: boolean;
    baseActivationNumber: number;
    revisionNumber: number;
    edits: number;
    firstDiagnostic?: string;
  };
  latestRevisionNumber: number;
  historical: boolean;
  disposition: ProposalReviewDisposition;
  factoryActive: boolean;
  /** Factory managers may read validation, publication, adoption and outcomes. */
  canManage: boolean;
  workspaceOperator: boolean;
  hasFailureGroup: boolean;
  evidence: { support: number; minimum: number } | null;
  validation: FactoryImprovementValidationReceipt | null | undefined;
  publication: FactoryImprovementPublication | null | undefined;
  adoption: FactoryImprovementAdoption | null | undefined;
  outcomes: FactoryImprovementOutcomes | null | undefined;
  activeRelease: ActiveRelease | null | undefined;
  canAdopt: boolean;
};

function outcomeVerdict(
  input: LifecycleInput,
  adoption: FactoryImprovementAdoption,
): { status: StatusLabel; verdict: LifecycleVerdict; caption: string; done: boolean } {
  const { outcomes } = input;
  const adopted = adoption.adopted.activationNumber;
  const baseline = adoption.baseline.activationNumber;
  if (!outcomes) {
    return {
      status: { label: "Adopted", value: "complete" },
      verdict: {
        tone: "neutral",
        headline: `Adopted as release #${adopted}.`,
        detail: "Production outcomes could not be loaded. Reload to retry.",
      },
      caption: "Unavailable",
      done: false,
    };
  }
  const state = outcomeState(outcomes);
  const status = outcomeStates[state];
  const before = formatPercentFromBps(outcomes.baseline.approvalRateBps);
  const after = formatPercentFromBps(outcomes.candidate.approvalRateBps);
  const periods = `${plural(outcomes.baseline.admittedSessions, "session")} under release #${baseline} against ${formatCount(outcomes.candidate.admittedSessions)} under release #${adopted}. The two groups ran in different periods, so this does not prove the change caused the difference.`;
  switch (state) {
    case "restored": {
      const receipt = outcomes.restore.receipt!;
      return {
        status,
        verdict: {
          tone: "neutral",
          headline: `Release #${receipt.activationNumber} restored baseline release #${receipt.targetActivationNumber} on ${formatUtcDay(receipt.createdAt)}.`,
          // The receipt outlives later activations, so it records the restore, not today's head.
          detail: "Open the factory definition to see which release is active now.",
        },
        caption: "Baseline restored",
        done: true,
      };
    }
    case "degraded": {
      const canRollBack = outcomes.restore.eligible && input.workspaceOperator;
      return {
        status,
        verdict: {
          tone: "bad",
          headline: `Approval rate fell from ${before} to ${after} after adoption.`,
          detail: canRollBack
            ? `Sessions under release #${adopted} did worse than under release #${baseline}, beyond what unresolved sessions could change.`
            : !input.factoryActive
              ? "Rollback is unavailable for an archived factory."
              : !input.workspaceOperator
                ? "A workspace owner or admin can review rollback."
                : `Release #${adopted} is no longer current. Review the current release before restoring a baseline.`,
          action: canRollBack ? { kind: "rollback" } : undefined,
        },
        caption: "Degradation observed",
        done: false,
      };
    }
    case "measuring": {
      const completed = completedSessions(outcomes.candidate);
      return {
        status,
        verdict: {
          tone: "neutral",
          headline: `Measuring: ${formatCount(completed)} of ${formatCount(outcomes.minimumCompleted)} completed sessions under release #${adopted}.`,
          detail: `A result needs ${plural(outcomes.minimumCompleted, "completed session")} under each release; release #${baseline} has ${formatCount(completedSessions(outcomes.baseline))}.`,
        },
        caption: `${formatCount(completed)} of ${formatCount(outcomes.minimumCompleted)} completed sessions`,
        done: false,
      };
    }
    case "inconclusive":
      return {
        status,
        verdict: {
          tone: "warn",
          headline: "The outcome is inconclusive because outcome coverage is incomplete.",
          detail: periods,
        },
        caption: "Inconclusive",
        done: false,
      };
    case "observed":
      return {
        status,
        verdict: {
          tone: "good",
          headline:
            outcomes.baseline.approvalRateBps !== null &&
            outcomes.candidate.approvalRateBps !== null
              ? `Approval rate went from ${before} to ${after} after adoption, with no degradation observed.`
              : "No degradation observed after adoption.",
          detail: periods,
          action: input.hasFailureGroup ? { kind: "failure-group" } : undefined,
        },
        caption: "No degradation observed",
        done: true,
      };
  }
}

/** Why an operator cannot adopt a merged, qualified revision (the command was withheld). */
function adoptionBlocker(input: LifecycleInput) {
  if (input.adoption === undefined)
    return "The adoption record could not be loaded. Reload to retry.";
  if (!input.activeRelease) return "The active release could not be confirmed. Reload to retry.";
  if (!input.publication?.headCommitSha)
    return "The pull request’s head commit isn’t recorded yet. Reload to retry.";
  return "The recorded pull request link isn’t a GitHub pull request, so adoption can’t start here.";
}

/** Maps the loaded records to one status, a five-step track and the single next step. */
export function improvementLifecycle(input: LifecycleInput): ImprovementLifecycle {
  const { proposal, validation, publication, adoption } = input;
  const base = proposal.baseActivationNumber;
  const restricted = !input.canManage;
  const invalid = proposal.status === "invalid";
  const qualification = restricted ? null : qualificationState(validation);
  const dismissed = input.disposition === "dismissed";

  const evidenceStep: StepperStep = {
    label: "Evidence",
    caption: input.evidence
      ? `${plural(input.evidence.support, "session")} cited, ${formatCount(input.evidence.minimum)} needed`
      : "Unavailable",
    state: "done",
  };
  const changeStep: StepperStep = invalid
    ? { label: "Change", caption: "Invalid candidate", state: "current" }
    : {
        label: "Change",
        caption: `${plural(proposal.edits, "edit")}, candidate compiled`,
        state: "done",
      };

  let qualificationStep: StepperStep;
  if (adoption) {
    qualificationStep = { label: "Qualification", caption: "Qualified", state: "done" };
  } else if (restricted) {
    qualificationStep = {
      label: "Qualification",
      caption: "Visible to factory managers",
      state: "upcoming",
    };
  } else if (invalid) {
    qualificationStep = {
      label: "Qualification",
      caption: "Needs a valid candidate",
      state: "upcoming",
    };
  } else if (qualification === "qualified") {
    qualificationStep = {
      label: "Qualification",
      caption: "Qualified on both suites",
      state: "done",
    };
  } else if (qualification === "active" && validation) {
    const pairs = resolvedPairs(validation);
    qualificationStep = {
      label: "Qualification",
      caption: `${formatCount(pairs.resolved)} of ${formatCount(pairs.planned)} pairs resolved`,
      state: "current",
    };
  } else {
    qualificationStep = {
      label: "Qualification",
      caption: qualificationStates[qualification ?? "unavailable"].label,
      state: "current",
    };
  }

  const pull = publication?.pullRequest
    ? pullRequestLink(publication.pullRequest.number, publication.pullRequest.url)
    : null;
  let adoptionStep: StepperStep;
  if (adoption) {
    adoptionStep = {
      label: "Adoption",
      caption: `Release #${adoption.adopted.activationNumber}, adopted ${formatUtcDay(adoption.createdAt)}`,
      state: "done",
    };
  } else if (qualification === "qualified") {
    const pr = publication?.pullRequest;
    adoptionStep = {
      label: "Adoption",
      caption:
        publication === undefined
          ? "Unavailable"
          : !publication
            ? "No pull request yet"
            : !pr
              ? "Opening pull request"
              : pr.state === "merged"
                ? "Merged on GitHub, waiting on you"
                : pr.state === "closed"
                  ? `Pull request #${pr.number} closed`
                  : `Pull request #${pr.number} open`,
      state: "current",
    };
  } else {
    adoptionStep = {
      label: "Adoption",
      caption: restricted ? "Visible to factory managers" : "Starts after qualification",
      state: "upcoming",
    };
  }

  const outcome = adoption ? outcomeVerdict(input, adoption) : null;
  const outcomeStep: StepperStep = outcome
    ? { label: "Outcome", caption: outcome.caption, state: outcome.done ? "done" : "current" }
    : { label: "Outcome", caption: "Starts after adoption", state: "upcoming" };

  const steps = [evidenceStep, changeStep, qualificationStep, adoptionStep, outcomeStep];
  // A track has at most one current step: the first that is not done.
  const firstOpen = steps.findIndex((step) => step.state !== "done");
  steps.forEach((step, index) => {
    if (step.state === "current" && index !== firstOpen) step.state = "upcoming";
  });
  const currentStep = firstOpen === -1 ? 5 : firstOpen + 1;

  const result = (status: StatusLabel, verdict: LifecycleVerdict): ImprovementLifecycle => ({
    status,
    steps,
    currentStep,
    verdict,
    adopted: Boolean(adoption),
  });

  if (outcome) return result(outcome.status, outcome.verdict);

  if (input.historical) {
    return result(
      { label: "Earlier revision", value: "archived" },
      {
        tone: "neutral",
        headline: `This is revision ${proposal.revisionNumber}; revision ${input.latestRevisionNumber} is the latest.`,
        detail: "Earlier revisions can’t be qualified, published or adopted.",
        action: { kind: "latest-revision" },
      },
    );
  }
  if (dismissed) {
    return result(improvementReviewStates.dismissed, {
      tone: "neutral",
      headline: "This revision was dismissed.",
      detail: "It can no longer be qualified, published or adopted. Its discussion is kept.",
    });
  }
  if (invalid) {
    return result(
      { label: "Invalid candidate", value: "blocked" },
      {
        tone: "bad",
        headline: proposal.firstDiagnostic
          ? `The candidate is invalid: ${proposal.firstDiagnostic}`
          : "The candidate is invalid.",
        detail: "It can’t be qualified. Request a revision or dismiss it.",
        action: { kind: "discussion", label: "Revise or dismiss" },
      },
    );
  }
  if (restricted) {
    return result(improvementReviewStates[input.disposition], {
      tone: "neutral",
      headline:
        "Factory managers can see this proposal’s qualification, pull request and adoption.",
      detail: "You can read the evidence, the change and the discussion.",
    });
  }
  // `baseCurrent` and the active release are read separately; trust whichever shows a newer
  // release. An unreadable active release (undefined) falls back to `baseCurrent` alone.
  const releaseMoved = input.activeRelease != null && input.activeRelease.activationNumber !== base;
  if (!proposal.baseCurrent || releaseMoved) {
    const current = input.activeRelease?.activationNumber;
    return result(
      { label: "Release changed since proposal", value: "needs_attention" },
      {
        tone: "warn",
        headline:
          current && current !== base
            ? `The active release changed: this proposal was compared with release #${base}, and release #${current} is now active.`
            : `The active release changed since this proposal was compared with release #${base}.`,
        detail: "Its comparison no longer applies. Request a revision against the current release.",
        action: { kind: "discussion", label: "Request a revision" },
      },
    );
  }
  if (!input.factoryActive) {
    return result(
      { label: "Factory archived", value: "archived" },
      {
        tone: "neutral",
        headline: "This factory is archived, so its proposals can’t move forward.",
        detail: "Qualification, publication and adoption records stay readable.",
      },
    );
  }

  switch (qualification) {
    case "unavailable":
      return result(
        { label: "Qualification unavailable", value: "blocked" },
        { tone: "neutral", headline: "Qualification could not be loaded. Reload to retry." },
      );
    case "not-run":
      return result(
        { label: "Not qualified", value: "not_started" },
        {
          tone: "neutral",
          headline: `Not qualified yet: run qualification against release #${base}.`,
          detail: `Qualification compares this candidate with release #${base} on a targeted and a held-out benchmark suite.`,
          action: { kind: "run-qualification" },
        },
      );
    case "active": {
      const pairs = resolvedPairs(validation!);
      return result(qualificationStates.active, {
        tone: "neutral",
        headline: `Qualifying: ${formatCount(pairs.resolved)} of ${formatCount(pairs.planned)} benchmark pairs resolved.`,
        detail: "Nothing is needed from you until the trials finish. Reload to see new results.",
      });
    }
    case "paused": {
      const pairs = resolvedPairs(validation!);
      return result(
        { label: "Qualification paused", value: qualificationStates.paused.value },
        {
          tone: "warn",
          headline: `Qualification is paused: ${formatCount(pairs.resolved)} of ${formatCount(pairs.planned)} benchmark pairs resolved.`,
          detail:
            "A paused comparison starts no new trials. Open each paused comparison below and resume its trials to get a result.",
        },
      );
    }
    case "failed":
    case "inconclusive":
    case "stale": {
      const reason = qualificationReason(validation!);
      const lead =
        qualification === "failed"
          ? "Qualification failed"
          : qualification === "stale"
            ? "Qualification is stale"
            : "Qualification was inconclusive";
      return result(
        {
          label:
            qualification === "failed" ? "Qualification failed" : `Qualification ${qualification}`,
          value: qualificationStates[qualification].value,
        },
        {
          tone: qualification === "failed" ? "bad" : "warn",
          headline: reason ? `${lead}: ${reason}.` : `${lead}.`,
          detail: "Request a revision or dismiss this one. The comparisons stay linked below.",
          action: { kind: "discussion", label: "Revise or dismiss" },
        },
      );
    }
    default:
      break;
  }

  // Qualified, not adopted.
  if (publication === undefined) {
    return result(qualificationStates.qualified, {
      tone: "neutral",
      headline: "The pull request record could not be loaded. Reload to retry.",
    });
  }
  if (publication === null) {
    return result(qualificationStates.qualified, {
      tone: "neutral",
      headline: "Qualified on both benchmark suites. Open a pull request to adopt it.",
      detail: "Adoption needs a pull request that a person approves and merges on GitHub.",
      action: { kind: "publish" },
    });
  }
  if (!publication.current && !publication.pullRequest) {
    // The scope moved before Wallie recorded a pull request; a retry from this revision would be
    // refused. GitHub may still hold a draft whose acknowledgment was lost, so don't deny one.
    return result(
      { label: "Pull request outdated", value: "needs_attention" },
      {
        tone: "warn",
        headline: "The pull request attempt no longer matches this revision.",
        detail:
          "Wallie has no pull request recorded for that attempt. Review the latest revision, and check the definition repository on GitHub for a leftover draft.",
      },
    );
  }
  if (!publication.pullRequest) {
    return result(
      { label: "Opening pull request", value: "running" },
      {
        tone: "neutral",
        headline: "Wallie is opening the pull request on GitHub.",
        detail: "If it doesn’t appear, retry. Retrying reuses the same branch and pull request.",
        action: { kind: "publish" },
      },
    );
  }
  const pr = publication.pullRequest;
  const prAction: LifecycleAction | undefined = pull
    ? { kind: "pull-request", number: pull.number, url: pull.url }
    : undefined;
  if (!publication.current) {
    return result(
      { label: "Pull request outdated", value: "needs_attention" },
      {
        tone: "warn",
        headline: `Pull request #${pr.number} no longer matches this revision.`,
        detail: "Review the latest revision and its pull request.",
        action: prAction,
      },
    );
  }
  if (pr.state === "merged") {
    return result(
      { label: "Ready to adopt", value: "awaiting_review" },
      {
        tone: "neutral",
        headline: `Ready to adopt: qualified on both benchmark suites, and pull request #${pr.number} is merged.`,
        detail: input.canAdopt
          ? "Adopting makes this configuration a new release for new sessions. Wallie verifies the GitHub approval and merge when you confirm."
          : !input.workspaceOperator
            ? "A workspace owner or admin can adopt it."
            : adoptionBlocker(input),
        action: input.canAdopt ? { kind: "adopt" } : undefined,
      },
    );
  }
  if (pr.state === "closed") {
    return result(
      { label: "Pull request closed", value: "failed" },
      {
        tone: "bad",
        headline: `Pull request #${pr.number} was closed without merging.`,
        detail: "Request a revision or dismiss this one.",
        action: prAction,
      },
    );
  }
  return result(
    { label: "Pull request open", value: "running" },
    {
      tone: "neutral",
      headline: `Waiting for approval and merge on GitHub: pull request #${pr.number}.`,
      detail: input.canAdopt
        ? "Once a person approves and merges it, adopt it below. Wallie checks both when you confirm."
        : "Once a person approves and merges it, a workspace owner or admin can adopt it.",
      action: prAction,
    },
  );
}

/* ------------------------------------------------------------------ list */

export type ListedProposal = {
  proposalId: string;
  revisionId: string;
  rationale: string;
  createdAt: string;
  status: "compiled" | "invalid";
  baseCurrent: boolean;
  disposition: ProposalReviewDisposition;
};

export type ListVerdict = {
  headline: string;
  detail?: string;
  count?: number;
  /** The proposal the verdict's action opens. */
  proposal?: ListedProposal;
};

/**
 * The list verdict. Counts are only stated when the page holds every proposal
 * the filters match (`complete`); otherwise it names the latest proposal.
 */
export function improvementListVerdict({
  complete,
  forGroup,
  proposals,
  reviewState,
}: {
  complete: boolean;
  forGroup: boolean;
  proposals: readonly ListedProposal[];
  reviewState?: ProposalReviewDisposition;
}): ListVerdict | null {
  const latest = proposals[0];
  if (!latest) return null;
  if (!complete) {
    return {
      headline: `The latest proposal, “${latest.rationale}”, was saved on ${formatUtcDay(latest.createdAt)}.`,
      detail: "Open it to see its qualification, pull request and outcome.",
      proposal: latest,
    };
  }
  const scope = forGroup ? " for this failure group" : "";
  if (reviewState) {
    const label = improvementReviewStates[reviewState].label;
    return {
      headline: `${plural(proposals.length, "proposal")}${scope} ${proposals.length === 1 ? "is" : "are"} in discussion state “${label}”.`,
      detail: "Open one to see its qualification, pull request and outcome.",
      count: proposals.length,
      proposal: latest,
    };
  }
  const active = proposals.filter(({ disposition }) => disposition !== "dismissed");
  if (!active.length) {
    return {
      headline:
        proposals.length === 1
          ? `The only proposal${scope} was dismissed.`
          : `All ${plural(proposals.length, "proposal")}${scope} were dismissed.`,
      detail: "New proposals appear after a failure diagnosis finishes.",
    };
  }
  const invalid = active.filter(({ status }) => status === "invalid").length;
  const changed = active.filter(
    ({ status, baseCurrent }) => status === "compiled" && !baseCurrent,
  ).length;
  const parts = [
    invalid
      ? `${formatCount(invalid)} ${invalid === 1 ? "has" : "have"} an invalid candidate`
      : null,
    changed
      ? `${formatCount(changed)} ${changed === 1 ? "was" : "were"} compared with a release that has since changed`
      : null,
  ].filter(Boolean);
  return {
    headline: `${plural(active.length, "proposal")}${scope} ${active.length === 1 ? "is" : "are"} still in discussion.`,
    detail: parts.length
      ? `Of these, ${parts.join(" and ")}.`
      : "Open one to see its qualification, pull request and outcome.",
    count: active.length,
    proposal: active[0],
  };
}

/** One status per list row: a blocking fact first, else the discussion state. */
export function listedProposalStatus(
  proposal: Pick<ListedProposal, "baseCurrent" | "disposition" | "status">,
): StatusLabel[] {
  const statuses: StatusLabel[] = [improvementReviewStates[proposal.disposition]];
  if (proposal.status === "invalid")
    statuses.unshift({ label: "Invalid candidate", value: "blocked" });
  else if (!proposal.baseCurrent)
    statuses.unshift({ label: "Release changed since proposal", value: "needs_attention" });
  return statuses;
}
