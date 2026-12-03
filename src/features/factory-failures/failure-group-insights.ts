import type {
  FailureCohortMember,
  FailureCohortSummary,
} from "@/lib/factory-failures/cohort-contracts";

import { isReadyFailureGroup } from "./failure-group-summary";

/*
 * Values derived in TypeScript from what the failure-group reads already
 * return. Each one is computed only when the loader returned the complete set
 * its label describes: the list and the member list are paged 25 at a time,
 * and a total or a date range over one page would be wrong.
 */

export type FailureGroupListOverview = {
  /** Every group matching the filters is on this page. */
  complete: boolean;
  groups: FailureCohortSummary[];
  /** Open groups with enough evidence, largest first. */
  ready: FailureCohortSummary[];
  /** Sum of failed runs over the groups (a run in two groups counts twice). */
  failures: number | null;
  readyFailures: number | null;
};

export function summarizeFailureGroupList(
  page: { cohorts: FailureCohortSummary[]; next_cohort_id: string | null },
  { after }: { after?: string },
): FailureGroupListOverview {
  const complete = !after && !page.next_cohort_id;
  const ready = page.cohorts.filter(isReadyFailureGroup);
  const sum = (groups: FailureCohortSummary[]) =>
    groups.reduce((total, group) => total + group.failure_count, 0);
  return {
    complete,
    groups: page.cohorts,
    ready,
    failures: complete ? sum(page.cohorts) : null,
    readyFailures: complete ? sum(ready) : null,
  };
}

export type PendingProposals = {
  /** Proposals not yet reviewed, by the failure group they cite. */
  byCohort: Map<string, number>;
  total: number;
};

/**
 * Proposals still waiting for review, when the improvements loader returned
 * them all on one page; otherwise null (the count would be a page count).
 */
export function pendingProposalsByCohort(
  list: { proposals: { cohortId: string | null }[]; nextProposalId: string | null } | null,
): PendingProposals | null {
  if (!list || list.nextProposalId) return null;
  const byCohort = new Map<string, number>();
  for (const { cohortId } of list.proposals) {
    if (cohortId) byCohort.set(cohortId, (byCohort.get(cohortId) ?? 0) + 1);
  }
  return { byCohort, total: list.proposals.length };
}

/** The member page holds every run behind the group's numbers. */
export function isCompleteMemberSet(input: {
  after?: string;
  nextMemberId: string | null;
  runSearch?: string;
  observedOn?: string;
}) {
  return !input.after && !input.nextMemberId && !input.runSearch && !input.observedOn;
}

const DAY_MS = 86_400_000;

function utcDayStart(ms: number) {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

export type FailureGroupTimeline = {
  firstSeen: string;
  lastSeen: string;
  /** One entry per UTC day, oldest first, ending today: distinct failed runs. */
  days: { day: string; failedRuns: number }[];
};

/** First and last failure and a per-day count, from the complete member set. */
export function failureGroupTimeline(
  members: readonly FailureCohortMember[],
  now: number = Date.now(),
  dayCount = 14,
): FailureGroupTimeline | null {
  if (!members.length) return null;
  const observed = members.map((member) => ({
    run: member.run_id,
    at: Date.parse(member.observed_at),
    raw: member.observed_at,
  }));
  const first = observed.reduce((a, b) => (b.at < a.at ? b : a));
  const last = observed.reduce((a, b) => (b.at > a.at ? b : a));
  const today = utcDayStart(now);
  const start = today - (dayCount - 1) * DAY_MS;
  const runsByDay = new Map<number, Set<string>>();
  for (const { run, at } of observed) {
    const day = utcDayStart(at);
    if (day < start || day > today) continue;
    const runs = runsByDay.get(day) ?? new Set<string>();
    runs.add(run);
    runsByDay.set(day, runs);
  }
  return {
    firstSeen: first.raw,
    lastSeen: last.raw,
    days: Array.from({ length: dayCount }, (_, index) => {
      const day = start + index * DAY_MS;
      return {
        day: new Date(day).toISOString().slice(0, 10),
        failedRuns: runsByDay.get(day)?.size ?? 0,
      };
    }),
  };
}

/** Members newest first, for a complete set; a page in id order stays as returned. */
export function newestFirst(members: readonly FailureCohortMember[]) {
  return [...members].sort(
    (a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at) || a.id.localeCompare(b.id),
  );
}

export type ConfigurationDimension =
  | "agentRevision"
  | "definitionRevision"
  | "executionRevision"
  | "model"
  | "scorerRevision"
  | "stage";

export type ConfigurationShare = { key: string | null; runs: number };

/**
 * Distinct failed runs per value of each part of the producing configuration.
 * Only call it with the complete member set.
 */
export function configurationBreakdown(members: readonly FailureCohortMember[]) {
  const dimensions: Record<ConfigurationDimension, (member: FailureCohortMember) => string | null> =
    {
      definitionRevision: (member) => member.configuration.definition_revision_id,
      // The group's configuration count also tells apart execution and scorer
      // revisions, so the breakdown has to show them for the counts to agree.
      executionRevision: (member) => member.configuration.execution_revision_id,
      scorerRevision: (member) =>
        member.source.kind === "scorer" ? member.source.scorer_revision_id : null,
      agentRevision: (member) => member.configuration.agent_prompt_revision_id,
      model: (member) =>
        `${member.configuration.model_provider} / ${member.configuration.model_name}`,
      stage: (member) => member.stage_name?.trim() || null,
    };
  const result = {} as Record<ConfigurationDimension, ConfigurationShare[]>;
  for (const [dimension, read] of Object.entries(dimensions) as [
    ConfigurationDimension,
    (member: FailureCohortMember) => string | null,
  ][]) {
    const runs = new Map<string | null, Set<string>>();
    for (const member of members) {
      const key = read(member);
      const set = runs.get(key) ?? new Set<string>();
      set.add(member.run_id);
      runs.set(key, set);
    }
    result[dimension] = [...runs]
      .map(([key, set]) => ({ key, runs: set.size }))
      .sort((a, b) => b.runs - a.runs || String(a.key).localeCompare(String(b.key)));
  }
  return result;
}

export function distinctRuns(members: readonly FailureCohortMember[]) {
  return new Set(members.map((member) => member.run_id)).size;
}
