// @vitest-environment jsdom

import { render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type {
  FailureCohortMember,
  FailureCohortSummary,
} from "@/lib/factory-failures/cohort-contracts";

import {
  FailureGroupDetailView,
  type FailureGroupDetailViewProps,
} from "./failure-group-detail-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const uuid = fc.uuid();
const sideName = { selected: "Selected runs group", remaining: "Remaining runs group" };

const cohort = fc.record<FailureCohortSummary>({
  id: uuid,
  agent_id: uuid,
  task_class_slug: fc.constant("build"),
  symptom_kind: fc.constantFrom("scorer", "validation"),
  symptom_label: fc.constant("check-a"),
  failure_count: fc.integer({ min: 1, max: 60 }),
  support_count: fc.integer({ min: 0, max: 9 }),
  minimum_support: fc.constant(3),
  version_count: fc.integer({ min: 1, max: 3 }),
  qualification: fc.constantFrom("qualified", "inconclusive"),
  qualification_reasons: fc.constant([]),
  review: fc.record({
    revision: fc.nat(5),
    disposition: fc.constantFrom("open", "dismissed", "split"),
    label: fc.constantFrom(null, "Renamed"),
    can_review: fc.boolean(),
  }),
  parent_cohort_id: fc.constant(null),
  partition: fc.constant(null),
  split_cohort_ids: fc.constant([]),
});

const evidence_state = fc.constantFrom("available", "withheld", "unavailable");
const member = fc.record<FailureCohortMember>({
  id: uuid,
  run_id: uuid,
  session_id: uuid,
  run_attempt_count: fc.integer({ min: 1, max: 9 }),
  session_title: fc.constantFrom(null, "Session"),
  session_number: fc.option(fc.nat(99)),
  stage_name: fc.constantFrom(null, "build"),
  observed_at: fc.constant("2026-01-02T10:00:00Z"),
  configuration: fc.record({
    definition_revision_id: uuid,
    execution_revision_id: uuid,
    agent_id: uuid,
    agent_prompt_revision_id: uuid,
    model_provider: fc.constant("provider"),
    model_name: fc.constant("model-a"),
  }),
  source: fc.oneof(
    fc.record({
      kind: fc.constant("scorer" as const),
      evaluation_job_id: uuid,
      evaluation_attempt_id: uuid,
      scorer_revision_id: uuid,
      evidence_state,
    }),
    fc.record({
      kind: fc.constant("validation" as const),
      validation_run_id: uuid,
      validation_record_key: fc.constant("check-a"),
      target_commit_sha: fc.constant(null),
      target_tree_sha: fc.constant(null),
      evidence_state,
    }),
  ),
});

function withView(
  shown: FailureCohortSummary,
  props: Partial<FailureGroupDetailViewProps>,
  check: (links: { text: string; url: URL }[]) => void,
) {
  const { container, unmount } = render(
    <FailureGroupDetailView
      agentNames={new Map()}
      back={null}
      cohort={shown}
      cohortParam={shown.id}
      complete
      diagnosisAgents={null}
      factoryQuery={{ factory: "f" }}
      filters={{}}
      firstPage={null}
      members={[]}
      nextPage={null}
      pageQuery={{ factory: "f" }}
      promptRevisionNumbers={new Map()}
      proposals={null}
      resourceScope={null}
      revisionOptions={new Map()}
      revisionPage={null}
      rows={props.members ?? []}
      scope={{ workspaceId: "w", factoryId: "f", factory: { status: "active" } }}
      split={null}
      splitGroups={[]}
      timeline={null}
      workspaceSlug="acme"
      {...props}
    />,
  );
  try {
    check(
      [...container.querySelectorAll("a")].map((link) => ({
        text: link.textContent ?? "",
        url: new URL(link.getAttribute("href")!, "https://wallie.test"),
      })),
    );
  } finally {
    unmount();
  }
}

describe("failure group page links", () => {
  // Fix: c199b68c (#833)
  it("name every split group by its recorded side, whichever groups are listed and in whatever order", () => {
    const splits = fc.uniqueArray(
      fc.record({ id: uuid, side: fc.constantFrom("selected" as const, "remaining" as const) }),
      { selector: ({ id }) => id, minLength: 1, maxLength: 3 },
    );
    fc.assert(
      fc.property(cohort, splits, (group, splitGroups) => {
        const shown = { ...group, split_cohort_ids: splitGroups.map(({ id }) => id) };
        withView(shown, { splitGroups }, (links) => {
          for (const { id, side } of splitGroups) {
            const names = links.filter(({ url }) => url.pathname.endsWith(id)).map((l) => l.text);
            expect(names).toEqual([sideName[side]]);
          }
        });
      }),
      {
        numRuns: 30,
        examples: [[fc.sample(cohort, 1)[0], [{ id: "split-part", side: "remaining" }]]],
      },
    );
  });

  // Fix: c199b68c (#833)
  it("open improvements for the original group, from it and from each part split from it", () => {
    fc.assert(
      fc.property(cohort, uuid, (original, partId) => {
        const part = { ...original, id: partId, parent_cohort_id: original.id };
        for (const shown of [
          original,
          { ...part, partition: "selected" as const },
          { ...part, partition: "remaining" as const },
        ])
          withView(shown, {}, (links) => {
            const targets = links
              .filter(({ url }) => url.pathname.endsWith("/improvements"))
              .map(({ url }) => url.searchParams.get("cohort"));
            expect(new Set(targets)).toEqual(new Set([original.id]));
          });
      }),
      { numRuns: 15 },
    );
  });

  // Fix: c199b68c (#833)
  it("open the run attempt and the evidence each listed failure was recorded on", () => {
    const members = fc.uniqueArray(member, {
      selector: ({ run_id }) => run_id,
      minLength: 1,
      maxLength: 4,
    });
    fc.assert(
      fc.property(cohort, members, (group, listed) => {
        withView(group, { members: listed, rows: listed }, (links) => {
          for (const { id, run_id, run_attempt_count, source } of listed) {
            const runLinks = links.filter(({ url }) => url.pathname.endsWith(`/runs/${run_id}`));
            const pins = runLinks.map(({ url }) =>
              url.searchParams.has("evaluationAttempt")
                ? url.searchParams.get("evaluationAttempt")
                : url.searchParams.get("attempt"),
            );
            expect(pins).toEqual([
              String(run_attempt_count),
              ...(source.kind === "scorer" ? [source.evaluation_attempt_id] : []),
            ]);
            const receipt = source.kind === "validation" && source.evidence_state === "available";
            const receipts = links.filter(({ url }) => url.pathname.endsWith(`/validation/${id}`));
            expect(receipts).toHaveLength(receipt ? 1 : 0);
          }
        });
      }),
      { numRuns: 30 },
    );
  });
});
