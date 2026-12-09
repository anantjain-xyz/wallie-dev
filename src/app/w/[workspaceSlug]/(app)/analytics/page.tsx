import { Suspense } from "react";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import {
  loadAnalyticsEvidence,
  loadAnalyticsPeriods,
  loadDeploymentEnvironments,
} from "@/features/factory-analytics/analytics-data";
import { loadAnalyticsLabels } from "@/features/factory-analytics/analytics-labels";
import {
  analyticsCoreFields,
  analyticsFieldsHref,
  analyticsScorerFields,
  applyAnalyticsFields,
} from "@/features/factory-analytics/analytics-navigation";
import { recoverAnalyticsFilters } from "@/features/factory-analytics/analytics-query";
import { AnalyticsReportingFilters } from "@/features/factory-analytics/analytics-reporting-filters";
import { RoutingCanaryComparison } from "@/features/factory-analytics/routing-canary-comparison";
import {
  loadRoutingCanaryComparison,
  type RoutingCanaryComparisonState,
} from "@/features/factory-analytics/routing-canary-data";
import { ReportingHealth } from "@/features/factory-analytics/reporting-health";
import { resolveAnalyticsFactory } from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";
import {
  ANALYTICS_DESCRIPTION,
  AnalyticsEvidenceView,
  AnalyticsView,
} from "@/features/factory-analytics/analytics-view";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { parseScorerTrendQuery } from "@/lib/factory-evaluations/score-trend-query";
import { loadScoreTrendPanel } from "@/lib/factory-evaluations/score-trends";
import { workspaceAnalyticsPath } from "@/lib/routes";

// Reporting aggregates tolerate brief staleness, and the page has a manual refresh.
// Revisiting the tab within 30 seconds reuses the last payload. See
// docs/performance/client-router-cache.md.
export const unstable_dynamicStaleTime = 30;

const ANALYTICS_FACTORY_RESET_PARAMS = [
  "metric",
  "period",
  "facet",
  "bucket",
  "scorerRevision",
  "cohort",
  "scoreSnapshot",
  "evaluationDay",
  "evaluationStatus",
  "beforeRunFinishedAt",
  "beforeScoreRun",
  "beforeRevisionAt",
  "beforeRevisionPolicy",
  "beforeCohortAt",
  "beforeCohortPolicy",
  "routingCanary",
  "routingAlert",
  "cursor",
] as const;

async function AnalyticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
  const factories = await loadActiveWorkspaceFactoryOptions(workspaceSlug);
  const factory = resolveAnalyticsFactory(factories, search.factory);
  if (!factory)
    return (
      <FactoryUnavailable
        actions={
          <FactorySelector
            factories={factories}
            resetParams={ANALYTICS_FACTORY_RESET_PARAMS}
            selectedValue="unavailable"
          />
        }
        description={
          factories.length ? "Choose a factory you can access to see its reports." : undefined
        }
        title="Analytics"
        workspaceSlug={workspaceSlug}
      />
    );

  const { query, errors, dates } = recoverAnalyticsFilters(search, { compareByDefault: true });
  const { currentMember, supabase, workspace } =
    await loadAuthenticatedWorkspaceContext(workspaceSlug);
  const scope = { supabase, workspaceId: workspace.id, factoryId: factory.id, query };
  const path = workspaceAnalyticsPath(workspaceSlug);
  const reportingWindow = {
    from: query.from.slice(0, 10),
    to: query.to.slice(0, 10),
  };
  const trendQuery = parseScorerTrendQuery({ ...search, ...reportingWindow });
  const scorerFields = analyticsScorerFields(trendQuery);
  const factorySelector = (
    <FactorySelector
      factories={factories}
      resetParams={ANALYTICS_FACTORY_RESET_PARAMS}
      selectedValue={factory.id}
    />
  );
  if (Object.values(errors).some(Boolean)) {
    return (
      <PageContainer>
        <PageHeader
          actions={factorySelector}
          actionsRightOnDesktop
          description={ANALYTICS_DESCRIPTION}
          title="Analytics"
        />
        <AnalyticsReportingFilters
          action={path}
          dates={dates}
          environments={await loadDeploymentEnvironments(scope)}
          errors={errors}
          factoryId={factory.id}
          query={query}
          scorerFields={scorerFields}
        />
      </PageContainer>
    );
  }
  if (query.evidence) {
    // The previous period's summaries feed only the compare-period view, the
    // merge and deploy spread comparison, and a throughput group's label.
    const usesComparison =
      query.evidence.period === "compare" ||
      ["merge", "deployment", "throughput"].includes(query.evidence.metric);
    const periodsRead = loadAnalyticsPeriods(
      usesComparison ? scope : { ...scope, query: { ...query, comparison: null } },
    );
    const evidenceRead = loadAnalyticsEvidence(scope);
    const labelsRead = Promise.all([periodsRead, evidenceRead]).then(([periods, evidence]) =>
      loadAnalyticsLabels(
        scope,
        [periods.primary, periods.comparison],
        evidence?.status === "ready" ? evidence.data : null,
      ),
    );
    return (
      <AnalyticsEvidenceView
        evidenceRead={evidenceRead}
        factory={factory}
        labelsRead={labelsRead}
        periodsRead={periodsRead}
        query={{ ...query, evidence: query.evidence }}
        scorerFields={scorerFields}
        workspaceId={workspace.id}
        workspaceSlug={workspace.slug}
      />
    );
  }

  const periodsRead = loadAnalyticsPeriods(scope);
  const environmentsRead = loadDeploymentEnvironments(scope);
  const labelsRead = periodsRead.then((periods) =>
    loadAnalyticsLabels(scope, [periods.primary, periods.comparison], null),
  );
  const scorerRead = trendQuery
    ? loadScoreTrendPanel(supabase, scope, trendQuery).catch(() => null)
    : Promise.resolve(null);
  const canReadCanary = factory.canManage === true;
  const unavailableCanary = {
    kind: "unavailable",
    alertRequested: Boolean(query.routingAlertId),
  } as const;
  const canaryRead: Promise<RoutingCanaryComparisonState | null> = canReadCanary
    ? loadRoutingCanaryComparison(supabase, {
        ...scope,
        canaryId: query.routingCanaryId,
        alertId: query.routingAlertId,
      }).catch(() => unavailableCanary)
    : Promise.resolve(query.routingCanaryId ? unavailableCanary : null);
  const coreFields = analyticsCoreFields(factory.id, query);
  const canaryHref = (override: Record<string, string | undefined>) =>
    analyticsFieldsHref(path, { ...coreFields, ...scorerFields, ...override }) + "#routing-canary";
  const canaryAlertHref = canaryRead.then((canary) =>
    canary?.kind === "ready" && canary.latestAlert
      ? canaryHref({
          routingCanary: canary.latestAlert.canaryId,
          routingAlert: canary.latestAlert.id,
        })
      : undefined,
  );
  return (
    <AnalyticsView
      environmentsRead={environmentsRead}
      factory={factory}
      factorySelector={factorySelector}
      query={query}
      reads={{
        periodsRead,
        labelsRead,
        scorerRead,
        canaryAlertHref,
        canary: (
          <Suspense fallback={null}>
            <RoutingCanarySection
              canManageFactory={factory.status === "active" && isWorkspaceOperator(currentMember)}
              canaryRead={canaryRead}
              factoryId={factory.id}
              latestAlertHref={canaryAlertHref}
              liveReportHref={canaryHref({ routingAlert: undefined })}
              workspaceSlug={workspace.slug}
            />
          </Suspense>
        ),
        dataHealth: (
          <Suspense fallback={<p className="type-secondary text-muted">Checking data health…</p>}>
            <DataHealth
              factoryId={factory.id}
              fieldsHref={(day) =>
                analyticsFieldsHref(path, {
                  ...applyAnalyticsFields({ from: day }, coreFields, {}, scorerFields),
                })
              }
              periodsRead={periodsRead}
              supabase={supabase}
              workspaceId={workspace.id}
            />
          </Suspense>
        ),
      }}
      scorerFields={scorerFields}
      search={search}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    />
  );
}

async function RoutingCanarySection({
  canaryRead,
  latestAlertHref,
  liveReportHref,
  ...props
}: Omit<Parameters<typeof RoutingCanaryComparison>[0], "state" | "latestAlertHref"> & {
  canaryRead: Promise<RoutingCanaryComparisonState | null>;
  latestAlertHref: Promise<string | undefined>;
}) {
  const [canary, alertHref] = await Promise.all([canaryRead, latestAlertHref]);
  if (!canary) return null;
  return (
    <RoutingCanaryComparison
      {...props}
      latestAlertHref={alertHref}
      liveReportHref={canary.kind === "retained" ? liveReportHref : undefined}
      state={canary}
    />
  );
}

function DataHealth({
  periodsRead,
  fieldsHref,
  ...props
}: Omit<Parameters<typeof ReportingHealth>[0], "periods" | "showSinceHref"> & {
  periodsRead: ReturnType<typeof loadAnalyticsPeriods>;
  fieldsHref: (day: string) => string;
}) {
  return (
    <ReportingHealth
      {...props}
      periods={periodsRead.catch(() => null)}
      showSinceHref={fieldsHref}
    />
  );
}

export default scopeFactoryIndex(AnalyticsPage, {
  route: "analytics",
  title: "Analytics",
  resetParams: ANALYTICS_FACTORY_RESET_PARAMS,
});
