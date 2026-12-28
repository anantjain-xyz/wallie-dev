import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import "server-only";

import { notFound } from "next/navigation";
import { z } from "zod";

import { FilterBar, Freshness } from "@/components/insights/filter-bar";
import { formatCount, formatUtcDateTime } from "@/components/insights/format";
import { BackLink } from "@/components/ui/back-link";
import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { BenchmarkComparisonExports } from "@/features/factory-benchmarks/benchmark-comparison-exports";
import { BenchmarkComparisonFilters } from "@/features/factory-benchmarks/benchmark-comparison-filters";
import {
  canRoute,
  comparisonMode,
  ComparisonVerdict,
  GiveUpSection,
  hasGiveUp,
  ProgressNextSteps,
  ProgressSection,
  QualityCostSection,
  RouteWorkSection,
  scoringPending,
} from "@/features/factory-benchmarks/benchmark-comparison-frontier";
import {
  comparisonIdentities,
  configurationNames,
} from "@/features/factory-benchmarks/benchmark-comparison-model";
import {
  BenchmarkComparisonRunDetails,
  BenchmarkComparisonTrials,
} from "@/features/factory-benchmarks/benchmark-comparison-results";
import {
  BenchmarkScheduleHandoffNote,
  comparisonScheduleHandoff,
  scheduleSentence,
  scheduleSummary,
} from "@/features/factory-benchmarks/benchmark-comparison-schedule";
import {
  BenchmarkComparisonResume,
  BenchmarkComparisonStart,
} from "@/features/factory-benchmarks/benchmark-comparison-start";
import { canAwaitScores } from "@/features/factory-benchmarks/benchmark-insights";
import {
  MODEL_PRICES_ANCHOR,
  modelPriceRows,
} from "@/features/factory-benchmarks/benchmark-model-price-model";
import { BenchmarkModelPrices } from "@/features/factory-benchmarks/benchmark-model-prices";
import { loadBenchmarkModelPrices } from "@/features/factory-benchmarks/benchmark-model-prices-data";
import { BenchmarkTrialRefresh } from "@/features/factory-benchmarks/benchmark-trial-refresh";
import { loadBenchmarkScope } from "@/features/factory-benchmarks/suites-data";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import {
  BenchmarkComparisonError,
  listBenchmarkComparisonExports,
  listBenchmarkComparisonsAwaitingScores,
  readBenchmarkComparison,
  readBenchmarkFrontier,
} from "@/lib/factory-benchmarks/comparison";
import {
  benchmarkComparisonExportListQuerySchema,
  benchmarkComparisonIdSchema,
  benchmarkComparisonQuerySchema,
  benchmarkNumberInputSchema,
} from "@/lib/factory-benchmarks/comparison-contracts";
import {
  benchmarkReplayPolicyLabels,
  benchmarkScorerLabel,
} from "@/lib/factory-benchmarks/comparison-labels";
import { benchmarkFrontierQuerySchema } from "@/lib/factory-benchmarks/frontier-contracts";
import { loadBenchmarkDefinitionChoices } from "@/lib/factory-benchmarks/experiment-axes";
import {
  workspaceBenchmarkComparisonPath,
  workspaceBenchmarkSuitePath,
  workspaceBenchmarkTrialPath,
  workspaceFactoryDefinitionPath,
} from "@/lib/routes";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const comparisonIds = z.object({
  workspaceSlug: z.string(),
  suiteId: benchmarkComparisonIdSchema,
  experimentId: benchmarkComparisonIdSchema,
});

const numberInput = benchmarkNumberInputSchema.transform(Number);

const qualityFloorPercent = numberInput
  .pipe(z.number().min(0).max(100))
  .transform((value) => value * 100)
  .refine((scaled) => Math.abs(scaled - Math.round(scaled)) < 1e-9)
  .transform((scaled) => String(Math.round(scaled)))
  .optional();

const minimumResolvedTrials = numberInput.pipe(z.number().int()).transform(String).optional();

/**
 * The cursor that puts `candidateKey` first on a page of configurations, so a
 * routing draft's evidence link lands on its row. Both reads page their
 * configurations in comparison order, so one cursor keeps them aligned.
 */
async function routingCandidateCursor(
  scope: Parameters<typeof readBenchmarkFrontier>[0],
  candidateKey: string,
) {
  const candidates = await scope.admin
    .from("factory_benchmark_experiment_candidates")
    .select("candidate_key")
    .eq("workspace_id", scope.workspaceId)
    .eq("factory_id", scope.factoryId)
    .eq("experiment_id", scope.experimentId)
    .not("comparison_position", "is", null)
    .order("comparison_position")
    .limit(100);
  if (candidates.error) throw candidates.error;
  const target = candidates.data.findIndex(({ candidate_key }) => candidate_key === candidateKey);
  if (target < 0) notFound();
  return candidates.data[target - 1]?.candidate_key;
}

export default async function BenchmarkComparisonPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; suiteId: string; experimentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [rawIds, query] = await Promise.all([params, searchParams]);
  const ids = comparisonIds.safeParse(rawIds);
  const trials = benchmarkComparisonQuerySchema.safeParse({
    trialsAfter: query.trialsAfter,
    limit: "24",
    candidateLimit: "16",
  });
  const history = benchmarkComparisonExportListQuerySchema.safeParse({
    beforeCapturedAt: query.beforeCapturedAt,
    beforeExportId: query.beforeExportId,
    limit: "12",
  });
  const constraints = z
    .object({ qualityFloorPercent, minResolvedTrials: minimumResolvedTrials })
    .safeParse(query);
  if (!constraints.success) notFound();
  const frontierQuery = benchmarkFrontierQuerySchema.safeParse({
    scorerRevisionId: query.scorerRevisionId,
    qualityFloorBps: constraints.data.qualityFloorPercent,
    minResolvedTrials: constraints.data.minResolvedTrials,
    afterCandidateKey: query.afterFrontierCandidateKey,
    limit: "16",
  });
  const routingCandidateKey = benchmarkFrontierQuerySchema.shape.afterCandidateKey.safeParse(
    query.routingCandidateKey,
  );
  if (
    !ids.success ||
    !trials.success ||
    !history.success ||
    !frontierQuery.success ||
    !routingCandidateKey.success
  )
    notFound();
  const { workspaceSlug, suiteId, experimentId } = ids.data;
  const [scope, access] = await Promise.all([
    loadBenchmarkScope(workspaceSlug, query.factory, suiteId),
    loadAuthenticatedWorkspaceContext(workspaceSlug),
  ]);
  if (!scope?.factory.canManage) notFound();
  const { workspaceId, factory } = scope;

  const reportScope = {
    admin: createSupabaseAdminClient(),
    workspaceId,
    factoryId: factory.id,
    actorUserId: access.user.id,
    experimentId,
  };
  const configurationCursor = routingCandidateKey.data
    ? await routingCandidateCursor(reportScope, routingCandidateKey.data)
    : frontierQuery.data.afterCandidateKey;
  const [comparison, exports, frontier] = await Promise.all([
    readBenchmarkComparison(reportScope, {
      ...trials.data,
      afterCandidateKey: configurationCursor,
    }),
    listBenchmarkComparisonExports(reportScope, history.data),
    readBenchmarkFrontier(reportScope, {
      ...frontierQuery.data,
      afterCandidateKey: configurationCursor,
    }),
  ]).catch((error: unknown) => {
    if (error instanceof BenchmarkComparisonError && [400, 403, 404].includes(error.status)) {
      notFound();
    }
    throw error;
  });
  if (comparison.suite.id !== suiteId || frontier.suite.id !== suiteId) notFound();

  const fetchSchedulePins =
    scope.canEdit && comparison.scheduleState === "unconfigured" && comparison.counts.eligible > 0;
  const requiresScorerChoice =
    comparison.scorers.length > 1 && !frontierQuery.data.scorerRevisionId;
  const mode = comparisonMode(frontier, comparison, requiresScorerChoice);
  const [definitions, policy, schedulePins, prices, awaiting] = await Promise.all([
    loadBenchmarkDefinitionChoices({
      supabase: scope.supabase,
      workspaceId,
      factoryId: factory.id,
      revisionIds: [
        ...new Set(comparison.candidates.map(({ definitionRevisionId }) => definitionRevisionId)),
      ],
      frozenAt: comparison.createdAt,
    }),
    scope.supabase
      .from("factory_benchmark_replay_policy_revisions")
      .select("revision_number,profile")
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factory.id)
      .eq("id", comparison.policyRevisionId)
      .eq("policy_digest", comparison.policyDigest)
      .maybeSingle(),
    fetchSchedulePins
      ? scope.supabase
          .from("factory_benchmark_experiment_candidates")
          .select(
            "qualification_id,canonical_model_key,worker_runtime,live_inference_connection_revision,sandbox_connection_revision",
          )
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factory.id)
          .eq("experiment_id", comparison.experimentId)
          .limit(100)
      : null,
    // Prices only matter once there is a result to price. A failed read
    // returns null and only the Model prices section says so.
    mode === "result"
      ? loadBenchmarkModelPrices(scope.supabase, workspaceId, frontier.items)
      : null,
    // The same answer the suite lists show. The frontier covers one scorer.
    canAwaitScores(comparison)
      ? listBenchmarkComparisonsAwaitingScores(reportScope, [experimentId])
      : null,
  ]);
  if (policy.error) throw policy.error;
  if (schedulePins?.error) throw schedulePins.error;
  const scheduleEndpoint = `/api/workspaces/${workspaceId}/factories/${factory.id}/benchmarks/experiments/${comparison.experimentId}/schedule`;
  const scheduleHandoff = comparisonScheduleHandoff({
    canConfigure: scope.canEdit,
    comparison,
    endpoint: scheduleEndpoint,
    policyProfile: policy.data?.profile,
    pins: schedulePins?.data ?? undefined,
  });
  // Only the two commands the schedule route would accept from this member
  // with what the page knows: a live configure with the frozen connection
  // revision, and resume. Fixture schedules need a key per task.
  const scheduleAction =
    scheduleHandoff?.kind === "live" ? (
      <BenchmarkComparisonStart
        connectionRevision={scheduleHandoff.connectionRevision}
        eligibleTrials={comparison.counts.eligible}
        endpoint={scheduleHandoff.endpoint}
        runnerRevision={scheduleHandoff.runnerRevision}
      />
    ) : scheduleHandoff?.kind === "resume" ? (
      <BenchmarkComparisonResume endpoint={scheduleHandoff.endpoint} />
    ) : null;
  const scheduleNote =
    scheduleHandoff?.kind === "blocked" || scheduleHandoff?.kind === "fixture" ? (
      <BenchmarkScheduleHandoffNote handoff={scheduleHandoff} />
    ) : null;

  const names = configurationNames(comparisonIdentities(frontier, comparison));
  const definitionLabelsByRevision = new Map(
    definitions.map(({ id, digest, label }) => [`${id}:${digest}`, label]),
  );
  const definitionLabels = new Map(
    comparison.candidates.flatMap(({ candidateKey, definitionRevisionId, definitionDigest }) => {
      const label = definitionLabelsByRevision.get(`${definitionRevisionId}:${definitionDigest}`);
      return label ? [[candidateKey, label] as const] : [];
    }),
  );
  const resultCursors = {
    factory: factory.id,
    trialsAfter: trials.data.trialsAfter,
    beforeCapturedAt: history.data.beforeCapturedAt,
    beforeExportId: history.data.beforeExportId,
  };
  const qualityFloorQuery =
    typeof query.qualityFloorPercent === "string" ? query.qualityFloorPercent : undefined;
  const minimumResolvedQuery =
    typeof query.minResolvedTrials === "string" ? query.minResolvedTrials : undefined;
  const href = (extra: Record<string, string | undefined>) =>
    workspaceBenchmarkComparisonPath(workspaceSlug, suiteId, experimentId, {
      ...resultCursors,
      scorerRevisionId: frontierQuery.data.scorerRevisionId,
      qualityFloorPercent: qualityFloorQuery,
      minResolvedTrials: minimumResolvedQuery,
      afterFrontierCandidateKey: configurationCursor,
      ...extra,
    });
  const suiteHref = workspaceBenchmarkSuitePath(workspaceSlug, suiteId, {
    factory: factory.id,
    revision: comparison.suite.revisionId,
  });
  const routingDraft =
    scope.canEdit && isWorkspaceOperator(access.currentMember)
      ? { workspaceId, workspaceSlug, factoryId: factory.id, factoryName: factory.name }
      : undefined;
  const showRoute = mode === "result" && routingDraft !== undefined && canRoute(frontier);
  const showGiveUp = mode === "result" && hasGiveUp(frontier);
  const priceRows =
    mode === "result"
      ? modelPriceRows(frontier.items, prices?.current ?? new Map(), prices?.pinned)
      : [];
  const pricesHref = priceRows.length ? `#${MODEL_PRICES_ANCHOR}` : undefined;
  const configurationFirstHref = configurationCursor
    ? `${href({ afterFrontierCandidateKey: undefined })}#cost-quality-frontier`
    : undefined;
  const configurationNextHref = frontier.nextCursor
    ? `${href({ afterFrontierCandidateKey: frontier.nextCursor.candidateKey })}#cost-quality-frontier`
    : undefined;
  const numbered = mode === "result" && [showGiveUp, true, showRoute].filter(Boolean).length > 1;
  let step = 0;
  const next = () => (numbered ? ++step : undefined);

  const { counts } = comparison;
  const left = counts.pending + counts.running;
  const awaitingScores = scoringPending(frontier, counts) || Boolean(awaiting?.has(experimentId));
  const finished =
    counts.terminal === counts.eligible
      ? `All ${formatCount(counts.eligible)} compared trials finished`
      : `${formatCount(counts.terminal)} of ${formatCount(counts.eligible)} compared trials finished`;
  const frozenAt = formatUtcDateTime(comparison.createdAt, { year: true });

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <WorkspaceResourceScope
        factoryId={factory.id}
        pathname={workspaceBenchmarkComparisonPath(
          workspaceSlug,
          rawIds.suiteId,
          rawIds.experimentId,
        )}
        workspaceSlug={workspaceSlug}
      />
      <PageHeader
        title={`Comparison of ${formatCount(comparison.candidateCount)} configurations`}
        className="mb-6 sm:mb-6"
        description={
          <>
            Which configuration should take this work, how sure the result is, and what it costs you
            in quality, money and time. {comparison.suite.name} · Revision{" "}
            {comparison.suite.revisionNumber}, frozen{" "}
            <time dateTime={comparison.createdAt}>{frozenAt}</time>.
          </>
        }
        eyebrow={
          <BackLink className="hover:text-foreground" href={suiteHref}>
            {comparison.suite.name}
          </BackLink>
        }
        eyebrowAsPlain
        actionsRightOnDesktop
        actions={
          comparison.scheduleState === "active" && (left > 0 || awaitingScores) ? (
            <BenchmarkTrialRefresh />
          ) : (
            <ButtonLink className="ui-button" href="#result-exports">
              Export results
            </ButtonLink>
          )
        }
      />
      <FilterBar
        freshness={
          <Freshness
            tone={left === 0 && !awaitingScores ? "good" : counts.terminal === 0 ? "idle" : "warn"}
          >
            {finished}
            {awaitingScores ? ", waiting for scores" : ""} · read{" "}
            <time dateTime={frontier.snapshotAt}>{formatUtcDateTime(frontier.snapshotAt)}</time>
          </Freshness>
        }
        label="Comparison basis"
      >
        {frontier.scorers.length ? (
          <BenchmarkComparisonFilters
            action={workspaceBenchmarkComparisonPath(workspaceSlug, suiteId, experimentId)}
            minimumResolved={frontier.policy.minimumResolved}
            preservedQuery={resultCursors}
            qualityFloorBps={frontier.policy.qualityFloorBps}
            requiresScorerChoice={requiresScorerChoice}
            scorerRevisionId={frontier.scorer?.id ?? null}
            scorers={frontier.scorers.map(({ id, name, revisionNumber }) => ({
              id,
              label: benchmarkScorerLabel(name, revisionNumber),
            }))}
          />
        ) : (
          <span className="type-secondary text-muted">
            No scorer was frozen with this comparison.
          </span>
        )}
      </FilterBar>
      <div className="space-y-10">
        <ComparisonVerdict
          comparison={comparison}
          frontier={frontier}
          mode={mode}
          names={names}
          pricesHref={pricesHref}
          routingAvailable={showRoute}
          scheduleAction={scheduleAction}
          scheduleNote={scheduleNote}
          suiteHref={suiteHref}
        />
        {mode === "progress" ? (
          <>
            <ProgressSection
              comparison={comparison}
              firstHref={configurationFirstHref}
              frontier={frontier}
              names={names}
              nextHref={configurationNextHref}
              scheduleSentence={scheduleSentence(comparison.scheduleState)}
            />
            <ProgressNextSteps
              comparison={comparison}
              frontier={frontier}
              names={names}
              refresh={<BenchmarkTrialRefresh className="ui-button px-2.5 py-1 text-xs" />}
            />
          </>
        ) : null}
        {mode === "result" ? (
          <>
            {showGiveUp ? (
              <GiveUpSection
                comparison={comparison}
                frontier={frontier}
                names={names}
                number={next()!}
              />
            ) : null}
            <QualityCostSection
              comparison={comparison}
              definitionLabels={definitionLabels}
              firstHref={configurationFirstHref}
              frontier={frontier}
              names={names}
              nextHref={configurationNextHref}
              number={next()}
              pricesHref={pricesHref}
            />
            {showRoute && routingDraft ? (
              <RouteWorkSection
                comparison={comparison}
                definitionHref={workspaceFactoryDefinitionPath(workspaceSlug, {
                  factory: factory.id,
                })}
                frontier={frontier}
                names={names}
                number={next()}
                routingDraft={routingDraft}
              />
            ) : null}
            <BenchmarkModelPrices
              canManage={isWorkspaceOperator(access.currentMember)}
              loadFailed={prices === null}
              rows={priceRows}
              workspaceId={workspaceId}
            />
          </>
        ) : null}
        <BenchmarkComparisonTrials
          comparison={comparison}
          firstHref={
            trials.data.trialsAfter
              ? `${href({ trialsAfter: undefined })}#comparison-trials`
              : undefined
          }
          names={names}
          nextHref={
            comparison.nextCursor
              ? `${href({ trialsAfter: comparison.nextCursor.trialId })}#comparison-trials`
              : undefined
          }
          pageKey={`${experimentId}:${trials.data.trialsAfter ?? ""}`}
          scorerRevisionId={frontier.scorer?.id ?? null}
          trialHref={(trialId) =>
            workspaceBenchmarkTrialPath(workspaceSlug, suiteId, experimentId, trialId, {
              factory: factory.id,
              trialsAfter: trials.data.trialsAfter,
              scorerRevisionId: frontierQuery.data.scorerRevisionId,
              qualityFloorPercent: qualityFloorQuery,
              minResolvedTrials: minimumResolvedQuery,
              afterFrontierCandidateKey: configurationCursor,
            })
          }
        />
        <BenchmarkComparisonExports
          key={`${factory.id}:${experimentId}`}
          details={
            <BenchmarkComparisonRunDetails
              comparison={comparison}
              policyLabel={
                policy.data
                  ? `Revision ${policy.data.revision_number} · ${benchmarkReplayPolicyLabels[policy.data.profile]}`
                  : "Replay policy revision unavailable"
              }
              scheduleNote={mode === "progress" ? null : scheduleNote}
              scheduleSummary={scheduleSummary(comparison.scheduleState, counts, awaitingScores)}
              suiteHref={suiteHref}
            />
          }
          endpoint={`/api/workspaces/${workspaceId}/factories/${factory.id}/benchmarks/experiments/${experimentId}/exports`}
          initialNow={new Date().toISOString()}
          initialReceipts={exports.items}
          pagination={
            history.data.beforeExportId || exports.nextCursor ? (
              <nav aria-label="Snapshot pages" className="flex flex-wrap gap-2 px-4 py-3 sm:px-5">
                {history.data.beforeExportId ? (
                  <ButtonLink
                    className="ui-button"
                    href={`${href({ beforeCapturedAt: undefined, beforeExportId: undefined })}#result-exports`}
                    prefetch={false}
                  >
                    Latest snapshots
                  </ButtonLink>
                ) : null}
                {exports.nextCursor ? (
                  <ButtonLink
                    className="ui-button"
                    href={`${href({
                      beforeCapturedAt: exports.nextCursor.capturedAt,
                      beforeExportId: exports.nextCursor.exportId,
                    })}#result-exports`}
                    prefetch={false}
                  >
                    Older snapshots
                  </ButtonLink>
                ) : null}
              </nav>
            ) : null
          }
        />
      </div>
    </PageContainer>
  );
}
