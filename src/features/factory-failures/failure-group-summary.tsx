import { Status, type StatusValue } from "@/components/ui/status";
import type { FailureCohortSummary } from "@/lib/factory-failures/cohort-contracts";
import { titleFromSlug } from "@/lib/utils";

export function failureGroupSymptom(cohort: FailureCohortSummary) {
  return (
    cohort.symptom_label ??
    (cohort.symptom_kind === "scorer" ? "Scorer failure" : "Validation failure")
  );
}

/** The failure type, in the words of the filter row. */
export function failureGroupKind(cohort: Pick<FailureCohortSummary, "symptom_kind">) {
  return cohort.symptom_kind === "scorer" ? "Scorer" : "Validation check";
}

export function failureGroupTitle(cohort: FailureCohortSummary) {
  if (cohort.review.label) return cohort.review.label;
  const symptom = failureGroupSymptom(cohort);
  if (cohort.partition === "selected") return `${symptom} · Selected runs`;
  if (cohort.partition === "remaining") return `${symptom} · Remaining runs`;
  return symptom;
}

/** Check keys read as code; scorer names and reviewed names read as prose. */
export function failureGroupTitleIsCode(cohort: FailureCohortSummary) {
  return cohort.symptom_kind === "validation" && !cohort.review.label && !!cohort.symptom_label;
}

/**
 * States the grouping rule for one group: same agent, same check or scorer,
 * same task class. Without it, two similar failures in separate groups look
 * like a bug.
 */
export function failureGroupRule(cohort: FailureCohortSummary, agentName: string | undefined) {
  const agent = agentName ? `the ${agentName} agent` : "an agent whose name is unavailable";
  const symptom =
    cohort.symptom_kind === "scorer"
      ? cohort.symptom_label
        ? `the scorer ${cohort.symptom_label}`
        : "a scorer whose name is unavailable"
      : cohort.symptom_label
        ? `the validation check ${cohort.symptom_label}`
        : "a validation check that can’t be named without evidence";
  const task = cohort.task_class_slug
    ? `on ${titleFromSlug(cohort.task_class_slug)} tasks`
    : "on tasks with no recorded task class";
  return `Every run where ${agent} failed ${symptom} ${task}.`;
}

export function isOpenFailureGroup(cohort: FailureCohortSummary) {
  return !cohort.partition && cohort.review.disposition === "open";
}

export function isReadyFailureGroup(cohort: FailureCohortSummary) {
  return isOpenFailureGroup(cohort) && cohort.qualification === "qualified";
}

export type FailureGroupState = { label: string; value: StatusValue };

/**
 * One status per group. Review and evidence are independent in the data, but
 * only an open group has an evidence verdict worth acting on, so the closed
 * states win, and "Ready to investigate" (the state that needs the admin)
 * takes the attention colour.
 */
export function failureGroupState(
  cohort: FailureCohortSummary,
  { proposalToReview = false }: { proposalToReview?: boolean } = {},
): FailureGroupState {
  if (cohort.partition) return { label: "Split from original", value: "archived" };
  if (cohort.review.disposition === "dismissed") return { label: "Dismissed", value: "archived" };
  if (cohort.review.disposition === "split") return { label: "Split", value: "archived" };
  if (proposalToReview) return { label: "Proposal to review", value: "awaiting_review" };
  if (cohort.qualification === "qualified")
    return { label: "Ready to investigate", value: "awaiting_review" };
  return { label: "Inconclusive", value: "queued" };
}

export function FailureGroupStatus({
  cohort,
  proposalToReview,
}: {
  cohort: FailureCohortSummary;
  proposalToReview?: boolean;
}) {
  const state = failureGroupState(cohort, { proposalToReview });
  return <Status label={state.label} value={state.value} />;
}

export function pluralize(count: number, one: string, many = `${one}s`) {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}

/** Why a group is inconclusive, as short sentences the admin can act on. */
export function failureGroupReasons(cohort: FailureCohortSummary) {
  return cohort.qualification_reasons.map((reason) => {
    switch (reason) {
      case "insufficient_support": {
        const missing = Math.max(cohort.minimum_support - cohort.support_count, 1);
        return `${pluralize(missing, "more session")} with evidence needed`;
      }
      case "mixed_versions":
        return `Runs used ${cohort.version_count} configurations`;
      case "missing_evidence":
        return "Evidence missing for some runs";
      case "missing_identity":
        return cohort.task_class_slug
          ? "Configuration not fully recorded"
          : "Task class not recorded";
    }
  });
}

export function failureGroupConfigurations(cohort: FailureCohortSummary) {
  return cohort.version_count === 1
    ? "One configuration"
    : pluralize(cohort.version_count, "configuration");
}
