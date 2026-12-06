import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { isProductionDeploy } from "@/env/deploy";
import { FailureGroupFilters } from "@/features/factory-failures/failure-group-filters";
import { summarizeFailureGroupList } from "@/features/factory-failures/failure-group-insights";
import { FailureGroupListView } from "@/features/factory-failures/failure-group-list-view";
import type { FailureCohortSummary } from "@/lib/factory-failures/cohort-contracts";

const workspace = { id: "failure-groups-workspace", name: "Acme Corp", slug: "proof" };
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

// The list view's test fixture: one ready group, one inconclusive, one with a proposal waiting.
const cohorts = [
  group(1),
  group(2, {
    qualification: "inconclusive",
    qualification_reasons: ["insufficient_support"],
    support_count: 2,
  }),
  group(3),
];

type Disposition = "dismissed" | "open" | "split";

/** The failure group list with fixture groups, for layout checks without seeded failures. */
export default async function FailureGroupsFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ disposition?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const { disposition: requested } = await searchParams;
  const disposition = (["open", "dismissed", "split"] as const).find(
    (value): value is Disposition => value === requested,
  );
  const path = "/dev/failure-groups";
  return (
    <AppShell
      workspace={workspace}
      onboarding={null}
      pathnameOverride="/w/proof/failure-groups"
      viewerId="proof-viewer"
      viewerEmail="preview@example.com"
      viewerAvatarUrl={null}
      workspaceAvatarUrl={null}
    >
      <PageContainer>
        <PageHeader
          className="mb-6 sm:mb-6"
          description="What keeps going wrong in this factory, how big each problem is, and which one to look at first."
          title="Failure groups"
        />
        <FailureGroupFilters
          applied={{ symptom: "", revision: "", disposition: disposition ?? "" }}
          clearHref={path}
          factoryId="fixture-factory"
          path={path}
          pinned={[]}
          revisions={{ options: [], next: null }}
        />
        <FailureGroupListView
          agentNames={new Map([[uuid(900), "Builder"]])}
          disposition={disposition}
          firstPage
          groupHref={(id) => `${path}#${id}`}
          improvementsHref={path}
          overview={summarizeFailureGroupList({ cohorts, next_cohort_id: null }, {})}
          pages={{}}
          pending={{ byCohort: new Map([[uuid(3), 1]]), total: 1 }}
        />
      </PageContainer>
    </AppShell>
  );
}
