import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { Verdict } from "@/components/insights/verdict";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { isProductionDeploy } from "@/env/deploy";
import {
  BenchmarkSuitesTable,
  catalogVerdict,
} from "@/features/factory-benchmarks/benchmark-catalog-view";
import type { BenchmarkComparisonItem } from "@/features/factory-benchmarks/benchmark-insights";

const workspace = { id: "benchmark-suites-workspace", name: "Acme Corp", slug: "proof" };

type SuiteFixture = Partial<Pick<BenchmarkComparisonItem, "awaitingScores" | "scheduleState">> & {
  name: string;
  terminal: number;
};

const fixtures: SuiteFixture[] = [
  { awaitingScores: true, name: "Invoice regressions", terminal: 12 },
  { name: "Search holdout", terminal: 12 },
  { name: "Import coverage", terminal: 7 },
  { awaitingScores: true, name: "Billing baseline", scheduleState: "paused", terminal: 12 },
  { name: "Release checks", scheduleState: "unconfigured", terminal: 0 },
];

const createdAt = "2026-12-01T09:00:00Z";

const comparisons = fixtures.map(
  ({ awaitingScores, name, scheduleState = "active", terminal }, index) => ({
    awaitingScores,
    counts: {
      admitted: terminal,
      canceled: 0,
      eligible: 12,
      excluded: 0,
      failed: terminal ? 1 : 0,
      pending: 12 - terminal,
      planned: 12,
      running: 0,
      started: terminal,
      succeeded: terminal ? terminal - 1 : 0,
      terminal,
      timedOut: 0,
      unavailable: 0,
    },
    createdAt,
    experimentId: `comparison-${index}`,
    repetitions: 2,
    scheduleState,
    suite: { id: `suite-${index}`, name, revisionId: `revision-${index}`, revisionNumber: 1 },
  }),
);

/** The suite catalog with each comparison state, for layout checks without seeded trials. */
export default function BenchmarkSuitesFixturePage() {
  if (isProductionDeploy()) notFound();
  const history = { complete: true, items: comparisons };
  return (
    <AppShell
      workspace={workspace}
      onboarding={null}
      pathnameOverride="/w/proof/benchmarks"
      viewerId="proof-viewer"
      viewerEmail="preview@example.com"
      viewerAvatarUrl={null}
      workspaceAvatarUrl={null}
    >
      <PageContainer>
        <PageHeader className="mb-6 sm:mb-6" title="Benchmarks" />
        <div className="space-y-10">
          <Verdict
            {...catalogVerdict({
              comparisonHref: ({ experimentId }) => `#${experimentId}`,
              comparisons: history,
            })}
          />
          <BenchmarkSuitesTable
            canEdit
            comparisons={history}
            factoryId="fixture-factory"
            suites={comparisons.map(({ suite }) => ({
              created_at: createdAt,
              name: suite.name,
              purpose: "regression",
              revision_number: 1,
              suite_id: suite.id,
              task_count: 3,
            }))}
            workspaceSlug="proof"
          />
        </div>
      </PageContainer>
    </AppShell>
  );
}
