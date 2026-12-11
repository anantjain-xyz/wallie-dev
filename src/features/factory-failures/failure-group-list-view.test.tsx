import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { FailureCohortSummary } from "@/lib/factory-failures/cohort-contracts";

import { summarizeFailureGroupList } from "./failure-group-insights";
import { FailureGroupListView, type FailureGroupListViewProps } from "./failure-group-list-view";

const uuid = (n: number) => `63400000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function group(n: number, overrides: Partial<FailureCohortSummary> = {}): FailureCohortSummary {
  return {
    id: uuid(n),
    agent_id: uuid(900),
    task_class_slug: "build",
    symptom_kind: "validation",
    symptom_label: `check-${n}`,
    failure_count: 10 * (5 - n),
    support_count: 4,
    minimum_support: 3,
    version_count: 1,
    qualification: "qualified",
    qualification_reasons: [],
    review: { revision: 0, disposition: "open", label: null, can_review: true },
    parent_cohort_id: null,
    partition: null,
    split_cohort_ids: [],
    ...overrides,
  };
}

const cohorts = [
  group(1),
  group(2, {
    qualification: "inconclusive",
    qualification_reasons: ["insufficient_support"],
    support_count: 2,
  }),
  group(3),
];

function view(props: Partial<FailureGroupListViewProps> & { next?: string | null } = {}) {
  const { next = null, ...rest } = props;
  return renderToStaticMarkup(
    <FailureGroupListView
      agentNames={new Map([[uuid(900), "Builder"]])}
      disposition={undefined}
      firstPage
      groupHref={(id) => `/groups/${id}`}
      improvementsHref="/improvements"
      overview={summarizeFailureGroupList({ cohorts, next_cohort_id: next }, {})}
      pages={{}}
      pending={{ byCohort: new Map([[uuid(3), 1]]), total: 1 }}
      {...rest}
    />,
  );
}

function phoneRows(html: string) {
  const start = html.indexOf('<ul class="sm:hidden"');
  return html.slice(start, html.indexOf("</ul>", start));
}

it("answers with the largest ready group and totals a complete list", () => {
  const html = view();
  expect(html).toContain(
    "2 of 3 open groups are ready to investigate, and check-1 is the largest.",
  );
  expect(html).toContain('href="/groups/' + uuid(1) + '"');
  expect(html).toContain("Failed runs in these groups");
  expect(html).toContain(">90<"); // 40 + 30 + 20
  expect(html).toContain("44% of failed runs listed");
  expect(html).toContain("Proposals to review");
  expect(html).toContain("Investigate check-1");
  expect(html).toContain("1 more session with evidence needed");
  // The group with a waiting proposal says so instead of "Ready to investigate".
  expect(html).toContain("Proposal to review");
  expect(html).toContain("3 groups · 90 failed runs");
  expect(html).toContain("The other open group is inconclusive.");
});

it("leaves out totals and shares when the groups span pages", () => {
  const html = view({ next: uuid(3), pages: { next: "/next" } });
  expect(html).toContain("check-1 is the largest failure group that is ready to investigate.");
  expect(html).not.toContain("How much is failing");
  expect(html).not.toContain("of failed runs listed");
  expect(html).toContain("3 groups on this page, largest first");
  expect(html).toContain("Next 25 groups");
});

it("shows only the table for closed groups and later pages", () => {
  const dismissed = view({ disposition: "dismissed" });
  expect(dismissed).not.toContain("What to do next");
  expect(dismissed).toContain("Dismissed groups");
  expect(view({ firstPage: false })).not.toContain("ready to investigate, and");
});

it("marks groups with a proposal waiting on later pages too", () => {
  const later = view({ firstPage: false, pages: { first: "/first" } });
  expect(later).toContain("Review proposal");
  expect(later).not.toContain("Proposals to review");
});

it("lists groups as two-line rows on phones and keeps the table from sm", () => {
  const html = view();
  // The table stays as it is from sm; below sm it gives way to a list.
  expect(html).toContain('class="relative overflow-x-auto max-sm:hidden"');
  expect(html).toContain('<ul class="sm:hidden" role="list">');
  const rows = phoneRows(html);
  expect(rows.match(/<li /g)).toHaveLength(3);
  // Name and failed runs first, then context and status, read in that order.
  expect(rows).toMatch(
    /check-1<\/span><span class="sr-only"> · <\/span><span[^>]*>40<span class="sr-only"> failed runs<\/span>/,
  );
  expect(rows).toContain("Builder · Build tasks");
  expect(rows).toContain("Ready to investigate");
  // An inconclusive group says why, and keeps agent and task class for screen readers.
  expect(rows).toContain(
    '1 more session with evidence needed</span><span class="sr-only"> · Builder · Build tasks</span>',
  );
  expect(rows).toContain("Proposal to review");
  expect(rows).not.toContain("<table");
  expect(rows).not.toContain("Investigate");
});

it("keeps the verdict to its headline and action on phones", () => {
  const html = view();
  expect(html).toContain("max-sm:[&amp;&gt;p]:hidden");
  expect(html).toContain('class="ui-button-primary max-sm:w-full"');
  // Size tiles and next steps wait for wider screens.
  expect(html).toMatch(/<section aria-labelledby="failure-groups-size" class="[^"]*max-sm:hidden/);
  expect(html).toMatch(/<section aria-labelledby="failure-groups-next" class="[^"]*max-sm:hidden/);
  expect(html).not.toMatch(
    /<section aria-labelledby="failure-groups-table" class="[^"]*max-sm:hidden/,
  );
});

it("shows the evidence context for closed groups on phones", () => {
  const html = view({
    disposition: "dismissed",
    overview: summarizeFailureGroupList(
      {
        cohorts: [
          group(2, {
            qualification: "inconclusive",
            qualification_reasons: ["insufficient_support"],
            review: { revision: 1, disposition: "dismissed", label: null, can_review: true },
          }),
        ],
        next_cohort_id: null,
      },
      {},
    ),
  });
  const rows = phoneRows(html);
  expect(rows).toContain("Dismissed");
  expect(rows).toContain("Builder · Build tasks");
  expect(rows).not.toContain("more session with evidence needed");
});

it("links group titles without a resting underline", () => {
  const html = view();
  const titleLink =
    [...html.matchAll(/<a[^>]*href="\/groups\/[^"]*"[^>]*>/g)]
      .map((match) => match[0])
      .find((anchor) => anchor.includes("font-semibold")) ?? "";
  expect(titleLink).not.toBe("");
  expect(titleLink).toContain("font-semibold");
  expect(titleLink).toContain("hover:text-accent");
  expect(titleLink).not.toMatch(/\bunderline\b/);
});
