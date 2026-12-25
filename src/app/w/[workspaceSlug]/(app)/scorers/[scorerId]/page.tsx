import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import { notFound } from "next/navigation";
import { z } from "zod";

import { ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { GlassFill } from "@/components/ui/glass";
import {
  ContentSection,
  PAGE_WIDTH_WITH_NAV,
  SectionNavLayout,
} from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import {
  ScorerRevisionPills,
  ScorerRevisionText,
  ScorerVerdictRules,
} from "@/features/factory-scorers/scorer-definition-view";
import { ScorerDraftGuard, ScorerDraftLink } from "@/features/factory-scorers/scorer-draft-guard";
import { scorerFactoryLabel } from "@/features/factory-scorers/scorer-factory-label";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import {
  loadScorerGovernanceData,
  ScorerCalibrationSection,
  scorerGovernanceEndpoint,
  scorerHealthHistoryPath,
  ScorerHealthSection,
} from "@/features/factory-scorers/scorer-governance-section";
import { ScorerOnThisPage, ScorerPinnedBar } from "@/features/factory-scorers/scorer-page-chrome";
import {
  loadScorerDetail,
  loadScorerPageScope,
  readSavedScorerRevision,
} from "@/features/factory-scorers/scorer-pages-data";
import { ScorerTrends } from "@/features/factory-scorers/scorer-trends";
import {
  scorerMeasureSentences,
  verdictRuleInput,
} from "@/features/factory-scorers/scorer-verdict-rules";
import { pinRevisionLabel } from "@/lib/factory-definitions/release-labels";
import { parseScorerTrendQuery } from "@/lib/factory-evaluations/score-trend-query";
import { loadScoreTrendPanel } from "@/lib/factory-evaluations/score-trends";
import {
  workspaceFactoryDefinitionPath,
  workspaceScorerDetailPath,
  workspaceScorersPath,
} from "@/lib/routes";
import { cn } from "@/lib/utils";

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const revisionNumber = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().max(2_147_483_647));

const linkClass = "text-accent underline underline-offset-4";

export default async function ScorerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; scorerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug, scorerId }, query] = await Promise.all([params, searchParams]);
  const scorerKey = uuid.safeParse(scorerId);
  const revision = uuid.optional().safeParse(query.revision);
  const before = revisionNumber.optional().safeParse(query.before);
  if (!scorerKey.success || !revision.success || !before.success) notFound();
  const scope = await loadScorerPageScope(workspaceSlug, query.factory, true);
  if (!scope) notFound();
  const data = await loadScorerDetail(scope, {
    scorerId: scorerKey.data,
    revisionId: revision.data,
    before: before.data,
  });
  if (!data) notFound();

  const { factory, factories, canEdit, canBind, workspaceId } = scope;
  const {
    scorer,
    latest,
    selected,
    inRelease,
    activationNumber,
    activePins,
    revisions,
    nextBeforeRevisionNumber,
    releaseUnavailable = false,
  } = data;
  const factoryQuery = { factory: factory.id };
  const canPin = canBind && factory.status === "active";
  const latestInRelease = activePins.includes(latest.id);
  const selectedInRelease = activePins.includes(selected.id);
  const pinHref = (revisionId: string) =>
    workspaceFactoryDefinitionPath(workspaceSlug, { ...factoryQuery, scorerRevision: revisionId });
  // The revision a save just created. Other managers may have saved newer ones since, so it
  // is found by id: in the history page when it is there, otherwise read on its own.
  const published = uuid.safeParse(query.published);
  const saved = published.success
    ? (revisions.find(({ id }) => id === published.data) ??
      (await readSavedScorerRevision(scope, {
        scorerId: scorer.id,
        revisionId: published.data,
      })))
    : null;
  const factoryLabel = scorerFactoryLabel(factory, factories ?? [factory]);
  const trendQuery = parseScorerTrendQuery(query);
  const revisionFilters = { ...factoryQuery, from: trendQuery?.from, to: trendQuery?.to };
  const revisionHref = (revisionId: string) =>
    workspaceScorerDetailPath(workspaceSlug, scorer.id, {
      ...revisionFilters,
      before: before.data,
      revision: revisionId,
    });
  const governanceScope = { workspaceId, factoryId: factory.id };
  const [trend, governance] = await Promise.all([
    trendQuery
      ? loadScoreTrendPanel(scope.supabase, { workspaceId, factoryId: factory.id }, trendQuery, {
          scorerId: scorer.id,
          scorerRevisionId: selected.id,
        }).catch(() => null)
      : null,
    loadScorerGovernanceData(scope.supabase, governanceScope, scorer.id, query),
  ]);
  const governancePath = workspaceScorerDetailPath(workspaceSlug, scorer.id, {
    ...trendQuery,
    factory: factory.id,
    revision: selected.id,
  });
  const endpoint = scorerGovernanceEndpoint(governanceScope, scorer.id);
  const otherInRelease = inRelease && inRelease.id !== selected.id ? inRelease : null;

  // Without the release, nothing on the page says what is or is not in it.
  const blocked =
    selectedInRelease || releaseUnavailable ? undefined : (
      <div className="space-y-3">
        <p className="type-secondary max-w-[65ch] text-muted">
          Revision {selected.revision_number} is not in a release, so no run is scored with it.
          {canPin ? null : " Ask a workspace owner or admin to pin it in Runtime & Releases."}
        </p>
        {canPin || otherInRelease ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {canPin ? (
              <ScorerDraftLink className="ui-button" href={pinHref(selected.id)}>
                <GlassFill />
                {pinRevisionLabel(selected.revision_number, "page")}
              </ScorerDraftLink>
            ) : null}
            {otherInRelease ? (
              <ScorerDraftLink
                className={cn("type-secondary", linkClass)}
                href={`${revisionHref(otherInRelease.id)}#scorer-trends`}
              >
                Show results for revision {otherInRelease.revision_number}
              </ScorerDraftLink>
            ) : null}
          </div>
        ) : null}
      </div>
    );

  const historyDetail =
    selected.id === latest.id ? (
      <p className="type-secondary text-muted">
        Revision {latest.revision_number} is the latest. Its rubric is in{" "}
        <a className={linkClass} href="#draft-rubric">
          Rubric
        </a>
        .
      </p>
    ) : (
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">
              Revision {selected.revision_number}
            </h3>
            <p className="type-annotation text-muted">
              {releaseUnavailable
                ? "Results shown above"
                : `${selectedInRelease ? "In release" : "Not in release"} · results shown above`}
            </p>
          </div>
          <span className="type-annotation rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
            Read-only
          </span>
        </div>
        <ScorerRevisionText definition={selected.definition}>
          <p className="type-secondary text-muted">{scorerMeasureSentences(selected.definition)}</p>
        </ScorerRevisionText>
        {canPin && !selectedInRelease && !releaseUnavailable ? (
          <ScorerDraftLink className="ui-button" href={pinHref(selected.id)}>
            <GlassFill />
            {pinRevisionLabel(selected.revision_number, "page")}
          </ScorerDraftLink>
        ) : null}
      </div>
    );

  return (
    <ScorerDraftGuard factoryId={factory.id}>
      <PageContainer className={cn(PAGE_WIDTH_WITH_NAV, "pt-5 sm:pt-10")}>
        <WorkspaceResourceScope
          factoryId={factory.id}
          pathname={workspaceScorerDetailPath(workspaceSlug, scorerId)}
          workspaceSlug={workspaceSlug}
        />
        <PageHeader
          actions={
            <ButtonAnchor className="ui-button" href="#revision-history">
              Revision history
            </ButtonAnchor>
          }
          actionsRightOnDesktop
          description={
            <span className="type-secondary">
              <span className="font-mono">{scorer.slug}</span> · {factoryLabel}
              {factory.status === "archived"
                ? " · Read only, archived factory"
                : !canEdit
                  ? " · Read only"
                  : ""}
            </span>
          }
          eyebrow={
            <ScorerDraftLink
              back
              className="hover:text-foreground"
              href={workspaceScorersPath(workspaceSlug, factoryQuery)}
            >
              Back to scorers
            </ScorerDraftLink>
          }
          eyebrowAsPlain
          title={scorer.name}
        />
        <SectionNavLayout nav={<ScorerOnThisPage />}>
          <ScorerPinnedBar
            canEdit={canEdit}
            inRelease={inRelease ? { revisionNumber: inRelease.revision_number } : null}
            latest={{ revisionNumber: latest.revision_number, inRelease: latestInRelease }}
            paused={governance.pause?.paused ?? false}
            pinHref={
              canPin && !latestInRelease && !releaseUnavailable ? pinHref(latest.id) : undefined
            }
            releaseHref={workspaceFactoryDefinitionPath(workspaceSlug, factoryQuery)}
            releaseUnavailable={releaseUnavailable}
            saved={
              saved ? (
                <p className="type-secondary text-muted" role="status">
                  <span className="font-medium text-foreground">
                    Revision {saved.revision_number} saved.
                  </span>{" "}
                  {releaseUnavailable
                    ? null
                    : !inRelease
                      ? "Nothing is scored until a release pins it."
                      : inRelease.id === saved.id
                        ? "It is in the release."
                        : inRelease.revision_number < saved.revision_number
                          ? `Runs are still scored with revision ${inRelease.revision_number} until a release pins revision ${saved.revision_number}.`
                          : `Runs are scored with revision ${inRelease.revision_number}.`}
                  {saved.id === latest.id ? null : (
                    <>
                      {` Revision ${latest.revision_number} has been saved since. `}
                      <ScorerDraftLink className={linkClass} href={revisionHref(saved.id)}>
                        Show revision {saved.revision_number}
                      </ScorerDraftLink>
                    </>
                  )}
                </p>
              ) : undefined
            }
          />
          <div className="mt-8 min-w-0 space-y-10">
            <ScorerTrends
              blocked={blocked}
              data={trend}
              description={`Revision ${selected.revision_number}${releaseUnavailable ? "" : selectedInRelease ? ", in release" : ", not in release"}. ${scorerMeasureSentences(selected.definition)}`}
              path={workspaceScorerDetailPath(workspaceSlug, scorer.id)}
              preserved={{
                factory: factory.id,
                revision: selected.id,
                before: before.data?.toString(),
              }}
              query={trendQuery}
              workspaceSlug={workspaceSlug}
            />
            <ScorerHealthSection
              beforePauseRevision={governance.beforePauseRevision}
              canEdit={canEdit}
              endpoint={endpoint}
              hasCohorts={
                trend
                  ? Boolean(trend.cohorts.length || trend.nextCohort || trend.policyId)
                  : undefined
              }
              historyPath={scorerHealthHistoryPath(governancePath, governance)}
              pause={governance.pause}
              scoring={releaseUnavailable ? null : inRelease !== null}
              stats={trend?.trend?.totals}
            />
            {canEdit ? (
              <ScorerForm
                draft={{
                  kind: "revise",
                  scorerId: scorer.id,
                  expectedRevisionNumber: latest.revision_number,
                  definition: latest.definition,
                }}
                factoryId={factory.id}
                factoryLabel={factoryLabel}
                key={scorer.id}
                release={
                  releaseUnavailable ? undefined : { inRelease: latestInRelease, activationNumber }
                }
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
              />
            ) : (
              <ContentSection
                description={`Revision ${latest.revision_number}, the latest. Only factory managers can change it.`}
                headingId="draft-rubric-heading"
                id="draft-rubric"
                title="Rubric"
              >
                <div className="ui-sheet min-w-0 space-y-5 p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      Revision {latest.revision_number}
                    </h3>
                    <ScorerRevisionPills
                      activationNumber={activationNumber}
                      inRelease={latestInRelease}
                      latest
                      showNotInRelease={!releaseUnavailable}
                    />
                  </div>
                  <ScorerRevisionText definition={latest.definition} />
                </div>
                <ScorerVerdictRules input={verdictRuleInput(latest.definition)} />
              </ContentSection>
            )}
            <ScorerCalibrationSection
              canEdit={canEdit}
              data={governance.calibration}
              endpoint={endpoint}
              factoryId={factory.id}
              path={governancePath}
              scorerId={scorer.id}
              scorerRevisionId={selected.id}
              scorerRevisionNumber={selected.revision_number}
              selection={governance.selection}
              workspaceSlug={workspaceSlug}
            />
            <ContentSection
              description="Select a revision to read its rubric and show its results above."
              headingId="revision-history-heading"
              id="revision-history"
              title="Revision history"
            >
              <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
                <div className="ui-sheet min-w-0 divide-y divide-border">
                  {revisions.length ? (
                    <ul aria-label="Revisions" className="divide-y divide-border">
                      {revisions.map((entry) => (
                        <li
                          className={cn(
                            "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3",
                            entry.id === selected.id && "bg-accent-soft",
                          )}
                          key={entry.id}
                        >
                          <ScorerDraftLink
                            aria-current={entry.id === selected.id ? "true" : undefined}
                            className="font-semibold text-foreground hover:text-accent"
                            href={revisionHref(entry.id)}
                          >
                            Revision {entry.revision_number}
                          </ScorerDraftLink>
                          {entry.id === latest.id || activePins.includes(entry.id) ? (
                            <ScorerRevisionPills
                              activationNumber={activationNumber}
                              inRelease={activePins.includes(entry.id)}
                              latest={entry.id === latest.id}
                              showNotInRelease={false}
                            />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="type-secondary px-4 py-3 text-muted">
                      No revisions on this page.
                    </p>
                  )}
                  {before.data || nextBeforeRevisionNumber ? (
                    <div className="flex flex-wrap gap-2 px-4 py-3">
                      {before.data ? (
                        <ButtonLink
                          className="ui-button"
                          href={workspaceScorerDetailPath(workspaceSlug, scorer.id, {
                            ...revisionFilters,
                            revision: selected.id,
                          })}
                        >
                          Latest revisions
                        </ButtonLink>
                      ) : null}
                      {nextBeforeRevisionNumber ? (
                        <ButtonLink
                          className="ui-button"
                          href={workspaceScorerDetailPath(workspaceSlug, scorer.id, {
                            ...revisionFilters,
                            before: nextBeforeRevisionNumber,
                            revision: selected.id,
                          })}
                        >
                          Older revisions
                        </ButtonLink>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {historyDetail}
              </div>
            </ContentSection>
          </div>
        </SectionNavLayout>
      </PageContainer>
    </ScorerDraftGuard>
  );
}
