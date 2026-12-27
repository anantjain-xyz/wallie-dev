import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { isProductionDeploy } from "@/env/deploy";
import { FailureGroupFilters } from "@/features/factory-failures/failure-group-filters";
import { summarizeFailureGroupList } from "@/features/factory-failures/failure-group-insights";
import { FailureGroupListView } from "@/features/factory-failures/failure-group-list-view";
import { cohorts, uuid } from "@/features/factory-failures/failure-group.fixtures";

const workspace = { id: "failure-groups-workspace", name: "Acme Corp", slug: "proof" };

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
