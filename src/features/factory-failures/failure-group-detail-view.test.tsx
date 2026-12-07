import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import type {
  FailureCohortMember,
  FailureCohortSummary,
} from "@/lib/factory-failures/cohort-contracts";

import { configurationBreakdown } from "./failure-group-insights";
import {
  FailureGroupDetailView,
  type FailureGroupDetailViewProps,
} from "./failure-group-detail-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const uuid = (n: number) => `63500000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const cohort: FailureCohortSummary = {
  id: uuid(1),
  agent_id: uuid(900),
  task_class_slug: "build",
  symptom_kind: "validation",
  symptom_label: "check-a",
  failure_count: 2,
  support_count: 2,
  minimum_support: 3,
  version_count: 2,
  qualification: "inconclusive",
  qualification_reasons: ["insufficient_support", "mixed_versions"],
  review: { revision: 0, disposition: "open", label: null, can_review: false },
  parent_cohort_id: null,
  partition: null,
  split_cohort_ids: [],
};

// Two runs that differ only in the execution revision.
function member(n: number): FailureCohortMember {
  return {
    id: uuid(100 + n),
    run_id: uuid(200 + n),
    session_id: uuid(300 + n),
    run_attempt_count: 1,
    session_title: `Session ${n}`,
    session_number: n,
    stage_name: "build",
    observed_at: `2026-01-0${n}T10:00:00Z`,
    configuration: {
      definition_revision_id: uuid(400),
      execution_revision_id: uuid(500 + n),
      agent_id: uuid(900),
      agent_prompt_revision_id: uuid(600),
      model_provider: "provider",
      model_name: "model-a",
    },
    source: {
      kind: "validation",
      validation_run_id: uuid(700 + n),
      validation_record_key: "check-a",
      target_commit_sha: null,
      target_tree_sha: null,
      evidence_state: "available",
    },
  };
}

const members = [member(1), member(2)];

function view(props: Partial<FailureGroupDetailViewProps> = {}) {
  return renderToStaticMarkup(
    <FailureGroupDetailView
      agentNames={new Map([[uuid(900), "Builder"]])}
      back={null}
      cohort={cohort}
      cohortParam={cohort.id}
      complete
      diagnosisAgents={null}
      factoryQuery={{ factory: uuid(2) }}
      filters={{}}
      firstPage={null}
      members={members}
      nextPage={null}
      pageQuery={{ factory: uuid(2) }}
      promptRevisionNumbers={new Map()}
      proposals={{ count: 0, more: false, toReview: 0, moreToReview: false }}
      resourceScope={null}
      revisionOptions={new Map()}
      revisionPage={null}
      rows={members}
      scope={{ workspaceId: uuid(3), factoryId: uuid(2), factory: { status: "active" } }}
      split={null}
      splitGroups={[]}
      timeline={null}
      workspaceSlug="acme"
      {...props}
    />,
  );
}

it("shows the configuration difference when runs differ only by execution revision", () => {
  expect(configurationBreakdown(members).executionRevision).toHaveLength(2);
  const html = view();
  expect(html).toContain("Runs used 2 configurations");
  expect(html).toContain("Execution revision");
  expect(html).not.toContain("None of the parts shown here differ");
});

it("doesn't claim no diagnosis finished when diagnosis status isn't loaded", () => {
  const html = view();
  expect(html).not.toContain("None finished yet");
  expect(html).toContain("Status unavailable");
  expect(
    view({ proposals: { count: 30, more: true, toReview: 24, moreToReview: true } }),
  ).toContain("more than 24 to review");
});

it("keeps the run filters when the revision filter is cleared", () => {
  const html = view({
    filters: { revision: uuid(400) },
    revision: uuid(400),
    runSearch: "deploy",
    observedOn: "2026-01-02",
  });
  const link = html.match(/href="([^"]+)"[^>]*>View all revisions/)?.[1]?.replaceAll("&amp;", "&");
  expect(link).toBeDefined();
  const params = new URL(link!, "https://example.test").searchParams;
  expect(params.get("revision")).toBeNull();
  expect(params.get("runSearch")).toBe("deploy");
  expect(params.get("observedOn")).toBe("2026-01-02");
});

it("says proposal state couldn't be loaded instead of reporting none", () => {
  const html = view({ proposals: null });
  expect(html).toContain("Improvement proposals for this group couldn’t be loaded.");
  expect(html).not.toContain("No improvement proposals cite this group yet.");
  expect(view()).toContain("No improvement proposals cite this group yet.");
});

it("links each agent prompt revision in the comparison when the configurations differ", () => {
  const mixed = members.map((item, index) => ({
    ...item,
    configuration: { ...item.configuration, agent_prompt_revision_id: uuid(600 + index) },
  }));
  const html = view({ members: mixed, rows: mixed });
  expect(html).toContain("Agent prompt revision");
  for (const id of [uuid(600), uuid(601)]) expect(html).toContain(`revision=${id}`);
});

it("links run evidence titles without a resting underline", () => {
  const html = view();
  const titleLink =
    [...html.matchAll(/<a[^>]*>/g)]
      .map((match) => match[0])
      .find((anchor) => anchor.includes("font-semibold") && anchor.includes("/runs/")) ?? "";
  expect(titleLink).not.toBe("");
  expect(titleLink).toContain("hover:text-accent");
  expect(titleLink).not.toMatch(/\bunderline\b/);
});
