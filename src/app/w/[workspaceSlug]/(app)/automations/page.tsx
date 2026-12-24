import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ComponentProps, type ReactNode } from "react";
import { z } from "zod";

import {
  workspaceLocationForRoute,
  workspaceScopeOptions,
} from "@/components/app-shell/workspace-location";
import {
  WorkspaceScopeForward,
  WorkspaceScopeHandoff,
} from "@/components/app-shell/workspace-scope-context";
import { WorkspaceScopeRequired } from "@/components/app-shell/workspace-scope-required";
import {
  loadWorkspaceRouteForward,
  loadWorkspaceRouteScope,
} from "@/components/app-shell/workspace-scope.server";
import { BackLink } from "@/components/ui/back-link";
import { ButtonLink } from "@/components/ui/button";
import {
  ContentSection,
  EmptyState,
  ListRow,
  ListSheet,
  PAGE_WIDTH_WITH_NAV,
  PinnedStatus,
  SectionNavLayout,
} from "@/components/ui/page-sections";
import { OnThisPage, PinnedBar, type OnThisPageGroup } from "@/components/ui/page-sections-client";
import { PageContainer, PageHeader, PageSection } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { AutomationAdmissionPanel } from "@/features/factory-automations/automation-admission-panel";
import {
  AutomationDraftNavigation,
  AutomationFactoryPicker,
} from "@/features/factory-automations/automation-draft-navigation";
import {
  AutomationDryRunPanel,
  automationDryRunDescription,
} from "@/features/factory-automations/automation-dry-run-panel";
import { AutomationEditor } from "@/features/factory-automations/automation-editor";
import {
  automationStatuses,
  automationTriggerSummary,
} from "@/features/factory-automations/automation-labels";
import { AutomationLinearCatalog } from "@/features/factory-automations/automation-linear-catalog";
import {
  AutomationOccurrenceHistory,
  automationWaitingCount,
} from "@/features/factory-automations/automation-occurrence-history";
import { AutomationRevisionSummary } from "@/features/factory-automations/automation-revision-summary";
import {
  AutomationSchedulePreview,
  type AutomationScheduleEvidence,
} from "@/features/factory-automations/automation-schedule-preview";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import {
  factoryAutomationListQuerySchema,
  factoryAutomationPathSchema,
  factoryAutomationReadQuerySchema,
  type factoryAutomationSnapshotSchema,
  type FactoryAutomationDefinition,
} from "@/lib/factory-automations/contracts";
import type { AutomationDryRunEvent } from "@/lib/factory-automations/dry-run-contracts";
import { automationHistoryCursorSchema } from "@/lib/factory-automations/operator-contracts";
import {
  listFactoryAutomationOccurrenceHistory,
  loadAutomationRepositories,
  loadAutomationRevisionNames,
  loadFactoryAutomationSetup,
} from "@/lib/factory-automations/operator-data";
import { previewFactoryAutomationSchedule } from "@/lib/factory-automations/schedule-service";
import {
  listFactoryAutomations,
  readAutomationAdmissionControl,
  readFactoryAutomation,
} from "@/lib/factory-automations/service";
import {
  automationDryRunApiPath,
  factoryAutomationApiPath,
  workspaceAutomationPreviewPath,
  workspaceConnectorsPath,
  workspaceFactoryDefinitionPath,
  workspaceSessionsPath,
} from "@/lib/routes";

import AutomationsLoading from "./loading";

const FACTORY_SWITCH_RESET_PARAMS = [
  "automation",
  "revision",
  "mode",
  "historyBefore",
  "historyBeforeId",
];

const selectionSchema = z
  .object({
    automation: factoryAutomationPathSchema.shape.automationId.optional(),
    revision: factoryAutomationReadQuerySchema.shape.revisionId,
    afterId: factoryAutomationListQuerySchema.shape.afterId,
    mode: z.literal("new").optional(),
    historyBefore: automationHistoryCursorSchema.shape.recordedAt.optional(),
    historyBeforeId: automationHistoryCursorSchema.shape.id.optional(),
  })
  .refine(
    ({ automation, revision, mode, historyBefore, historyBeforeId }) =>
      (!revision || !!automation) &&
      (!mode || !automation) &&
      (historyBefore && historyBeforeId ? !!automation : !historyBefore && !historyBeforeId),
  );

function defaultEvent(
  definition: FactoryAutomationDefinition,
  scheduledFor = "",
): AutomationDryRunEvent {
  const { trigger, filters } = definition;
  switch (trigger.kind) {
    case "schedule":
      return { kind: "schedule", scheduledFor };
    case "pull-request":
      return {
        kind: "pull-request",
        repositoryId: trigger.repositoryId,
        action: "actions" in filters ? (filters.actions[0] ?? "opened") : "opened",
        baseBranch: "baseBranches" in filters ? (filters.baseBranches[0] ?? "") : "",
      };
    case "issue-state":
      return {
        kind: "issue-state",
        stateId: "stateIds" in filters ? (filters.stateIds[0] ?? "") : "",
        teamId: "teamIds" in filters ? (filters.teamIds[0] ?? null) : null,
        projectId: "projectIds" in filters ? (filters.projectIds[0] ?? null) : null,
      };
  }
}

function UnavailableSelection({ href, malformed }: { href: string; malformed: boolean }) {
  return (
    <PageContainer>
      <PageHeader title="Automations" />
      <EmptyState
        action={
          <BackLink className="ui-button" href={href}>
            Back to automations
          </BackLink>
        }
        title={malformed ? "Automation link unavailable" : "Automation or revision unavailable"}
      />
    </PageContainer>
  );
}

const archivedDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function AutomationListRow({
  automation,
  href,
}: {
  automation: z.output<typeof factoryAutomationSnapshotSchema>;
  href: string;
}) {
  const { archivedAt, publishedRevisionId, draftRevisionId, revision } = automation;
  const status = archivedAt
    ? automationStatuses.archived
    : publishedRevisionId
      ? automationStatuses.published
      : automationStatuses.draft;
  const summary = automationTriggerSummary(revision.definition);
  return (
    <ListRow
      details={[
        archivedAt
          ? `${summary} · archived ${archivedDate.format(new Date(archivedAt))}`
          : publishedRevisionId
            ? summary
            : `${summary} · never published`,
      ]}
      href={href}
      name={revision.definition.name}
      status={
        <>
          <Status compact label={status.label} value={status.value} />
          {!archivedAt && publishedRevisionId && draftRevisionId !== publishedRevisionId ? (
            <span className="type-annotation rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
              Draft {revision.revision} not published
            </span>
          ) : null}
        </>
      }
    />
  );
}

async function SavedSchedule({
  schedule,
  ...props
}: Omit<ComponentProps<typeof AutomationSchedulePreview>, "preview"> & {
  schedule: Promise<AutomationScheduleEvidence>;
}) {
  return <AutomationSchedulePreview {...props} preview={await schedule} />;
}

async function SampleForRevision({
  schedule,
  definition,
  ...props
}: Omit<ComponentProps<typeof AutomationDryRunPanel>, "defaults"> & {
  schedule: Promise<AutomationScheduleEvidence> | null;
  definition: FactoryAutomationDefinition;
}) {
  const preview = await schedule;
  return <AutomationDryRunPanel {...props} defaults={defaultEvent(definition, preview?.next[0])} />;
}

function loadingSheet(label: string) {
  return (
    <p className="ui-sheet p-4 text-sm text-muted sm:p-5" role="status">
      {label}
    </p>
  );
}

export default async function AutomationSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
  const forward = await loadWorkspaceRouteForward({ route: "automations", search, workspaceSlug });
  if (forward) {
    return (
      <WorkspaceScopeForward href={forward}>
        <AutomationsLoading />
      </WorkspaceScopeForward>
    );
  }
  const snapshot = await loadWorkspaceRouteScope({
    picker: "guarded",
    resetParams: FACTORY_SWITCH_RESET_PARAMS,
    route: "automations",
    search,
    workspaceSlug,
  });
  const factories = workspaceScopeOptions(
    workspaceLocationForRoute("automations", workspaceSlug),
    snapshot.factories,
  );
  if (!factories.length) {
    const requested = typeof search.factory === "string" ? search.factory.toLowerCase() : null;
    const knownRoleBlock = snapshot.factories.some(
      ({ id, status, canManage }) =>
        status === "active" && !canManage && (snapshot.scope.kind === "pick" || requested === id),
    );
    return (
      <>
        <WorkspaceScopeHandoff snapshot={snapshot} />
        <PageContainer className="max-w-5xl">
          <PageHeader title="Automations" />
          <PageSection
            title={
              knownRoleBlock
                ? "Factory manager access required"
                : snapshot.scope.kind === "unavailable"
                  ? "Factory unavailable"
                  : "No factories are available for this view"
            }
          >
            <div className="ui-sheet space-y-3 p-4 sm:p-6">
              {knownRoleBlock && (
                <p className="text-sm text-muted">Ask a workspace owner or admin for access.</p>
              )}
              <ButtonLink
                className="ui-button"
                href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
              >
                View accessible sessions
              </ButtonLink>
              {snapshot.manageFactoriesHref && (
                <ButtonLink className="ui-button ml-2" href={snapshot.manageFactoriesHref}>
                  Manage factories
                </ButtonLink>
              )}
            </div>
          </PageSection>
        </PageContainer>
      </>
    );
  }
  if (snapshot.scope.kind !== "factory") {
    return (
      <WorkspaceScopeRequired
        route="automations"
        snapshot={snapshot}
        title="Automations"
        workspaceSlug={workspaceSlug}
      />
    );
  }

  const { workspaceId } = snapshot;
  const factoryId = snapshot.scope.factory.id;
  const picker = (
    <AutomationFactoryPicker
      factories={factories}
      factoryId={factoryId}
      resetParams={snapshot.resetParams}
    />
  );
  function inFactory(children: ReactNode) {
    return (
      <>
        <WorkspaceScopeHandoff snapshot={snapshot} />
        {children}
      </>
    );
  }
  function unavailableSelection(malformed = false, afterId?: string) {
    return inFactory(
      <AutomationDraftNavigation>
        {picker}
        <UnavailableSelection
          href={workspaceAutomationPreviewPath(workspaceSlug, { factory: factoryId, afterId })}
          malformed={malformed}
        />
      </AutomationDraftNavigation>,
    );
  }

  const parsed = selectionSchema.safeParse(search);
  if (!parsed.success) return unavailableSelection(true);
  const query = parsed.data;
  const { supabase, currentMember } = await loadAuthenticatedWorkspaceContext(workspaceSlug);
  const canDiscover = isWorkspaceOperator(currentMember);
  const scope = { workspaceId, factoryId };
  const list = await listFactoryAutomations(supabase, scope, query.afterId);
  if (!list) notFound();

  const pageSelection = { factory: factoryId, afterId: query.afterId };
  const newHref = workspaceAutomationPreviewPath(workspaceSlug, { ...pageSelection, mode: "new" });
  const listHref = workspaceAutomationPreviewPath(workspaceSlug, pageSelection);

  if (!query.automation && !query.mode) {
    const active = list.automations.filter(({ archivedAt }) => !archivedAt);
    const archived = list.automations.filter(({ archivedAt }) => archivedAt);
    const rowHref = (automation: string) =>
      workspaceAutomationPreviewPath(workspaceSlug, { ...pageSelection, automation });
    const paging =
      query.afterId || list.nextCursor ? (
        <nav aria-label="Automation pages" className="flex flex-wrap gap-2">
          {query.afterId ? (
            <ButtonLink
              className="ui-button"
              href={workspaceAutomationPreviewPath(workspaceSlug, { factory: factoryId })}
            >
              First page
            </ButtonLink>
          ) : null}
          {list.nextCursor ? (
            <ButtonLink
              className="ui-button"
              href={workspaceAutomationPreviewPath(workspaceSlug, {
                factory: factoryId,
                afterId: list.nextCursor,
              })}
            >
              Next page
            </ButtonLink>
          ) : null}
        </nav>
      ) : null;
    const firstRun = !list.automations.length && !query.afterId;
    return inFactory(
      <AutomationDraftNavigation key={JSON.stringify([workspaceId, factoryId, query])}>
        {picker}
        <PageContainer>
          <PageHeader
            title="Automations"
            description="Start sessions automatically from Linear issue states, GitHub pull requests, or schedules."
            actionsRightOnDesktop
            actions={
              firstRun ? null : (
                <ButtonLink href={newHref} className="ui-button shrink-0">
                  New automation
                </ButtonLink>
              )
            }
          />
          <div className="min-w-0 space-y-4">
            {active.length ? (
              <ListSheet footer={paging} label="Automations">
                {active.map((automation) => (
                  <AutomationListRow
                    automation={automation}
                    href={rowHref(automation.automationId)}
                    key={automation.automationId}
                  />
                ))}
              </ListSheet>
            ) : firstRun ? (
              <EmptyState
                action={
                  <ButtonLink href={newHref} className="ui-button ui-button-primary">
                    New automation
                  </ButtonLink>
                }
                description="An automation starts a session when a Linear issue changes state, a GitHub pull request event arrives, or a schedule comes due. You can dry-run it before it goes live."
                illustration="deliveries-idle"
                title="No automations yet"
              />
            ) : (
              <>
                <EmptyState
                  description={
                    query.afterId
                      ? "You’ve seen every automation in this list."
                      : "Nothing is live here yet. Create one or check the archive below."
                  }
                  illustration={query.afterId ? "page-end" : "deliveries-idle"}
                  title={query.afterId ? "No more automations" : "No active automations"}
                />
                {paging}
              </>
            )}
            {archived.length ? (
              <details className="min-w-0">
                <summary className="type-secondary w-fit cursor-pointer rounded-content py-2 text-muted focus-visible:outline-2 focus-visible:outline-accent">
                  Archived ({archived.length})
                </summary>
                <ListSheet className="mt-2" label="Archived automations">
                  {archived.map((automation) => (
                    <AutomationListRow
                      automation={automation}
                      href={rowHref(automation.automationId)}
                      key={automation.automationId}
                    />
                  ))}
                </ListSheet>
              </details>
            ) : null}
          </div>
        </PageContainer>
      </AutomationDraftNavigation>,
    );
  }

  const automationId = query.mode === "new" ? undefined : query.automation;
  const listed = list.automations.find((entry) => entry.automationId === automationId);
  const automation =
    listed && (!query.revision || listed.revision.id === query.revision)
      ? listed
      : automationId
        ? await readFactoryAutomation(
            supabase,
            { ...scope, automationId },
            { revisionId: query.revision },
          )
        : null;
  if (automationId && !automation) return unavailableSelection(false, query.afterId);

  const definition = automation?.revision.definition;
  const ruleScope = automation ? { ...scope, automationId: automation.automationId } : null;
  const editMode =
    query.mode === "new" ||
    (!query.revision &&
      Boolean(
        automation &&
        !automation.archivedAt &&
        automation.revision.id === automation.draftRevisionId,
      ));
  const activeRevision = Boolean(automation?.publishedRevisionId && !automation.archivedAt);
  const cursor =
    query.historyBefore && query.historyBeforeId
      ? { recordedAt: query.historyBefore, id: query.historyBeforeId }
      : undefined;
  function loadSchedule(snapshot: typeof automation) {
    const trigger = snapshot?.revision.definition.trigger;
    return ruleScope && snapshot && trigger?.kind === "schedule"
      ? previewFactoryAutomationSchedule(supabase, {
          ...ruleScope,
          revisionId: snapshot.revision.id,
          ...trigger,
        }).catch(() => null)
      : null;
  }
  const selectedSchedule = loadSchedule(automation);
  const [setup, history, control, published, revisionNames] = await Promise.all([
    editMode
      ? loadFactoryAutomationSetup(supabase, scope)
          .then((options) => ({ options, failed: false }))
          .catch(() => ({ options: null, failed: true }))
      : null,
    ruleScope && automation?.publishedRevisionId
      ? listFactoryAutomationOccurrenceHistory(supabase, ruleScope, cursor).catch(() => null)
      : null,
    ruleScope && activeRevision
      ? readAutomationAdmissionControl(supabase, ruleScope).catch(() => null)
      : null,
    ruleScope && activeRevision && automation?.publishedRevisionId
      ? automation.publishedRevisionId === automation.revision.id
        ? automation
        : readFactoryAutomation(supabase, ruleScope, {
            revisionId: automation.publishedRevisionId,
          }).catch(() => null)
      : null,
    definition ? loadAutomationRevisionNames(supabase, scope, definition) : null,
  ]);
  const liveTrigger = published?.revision.definition.trigger;
  const liveSchedule =
    liveTrigger?.kind === "schedule"
      ? selectedSchedule && published?.revision.id === automation?.revision.id
        ? selectedSchedule
        : loadSchedule(published)
      : null;
  const repositories =
    setup?.options?.repositories ??
    (definition?.trigger.kind === "pull-request"
      ? await loadAutomationRepositories(supabase, scope).catch(() => [])
      : []);
  const linearFilters = definition && "stateIds" in definition.filters ? definition.filters : null;
  const next = history?.nextCursor;
  const historySelection = {
    ...pageSelection,
    automation: automation?.automationId,
    revision: query.revision,
  };
  const waiting = automationWaitingCount(history);

  const statusSection =
    automation && activeRevision ? (
      <ContentSection
        description="Whether the published revision is starting sessions."
        headingId="automation-status-h"
        id="automation-status"
        title="Status"
      >
        <AutomationAdmissionPanel
          key={automation.automationId}
          activeRevision={activeRevision}
          publishedRevision={published?.revision.revision}
          initial={control}
          schedule={liveSchedule}
          scheduleTimeZone={liveTrigger?.kind === "schedule" ? liveTrigger.timeZone : undefined}
          endpoint={`${factoryAutomationApiPath(workspaceId, factoryId, automation.automationId)}/admission-control`}
        />
      </ContentSection>
    ) : null;
  const historySection = automation?.publishedRevisionId ? (
    <AutomationOccurrenceHistory
      history={history}
      workspaceSlug={workspaceSlug}
      revisionHref={(revision) =>
        workspaceAutomationPreviewPath(workspaceSlug, {
          ...pageSelection,
          automation: automation.automationId,
          revision,
        })
      }
      firstHref={
        cursor ? workspaceAutomationPreviewPath(workspaceSlug, historySelection) : undefined
      }
      nextHref={
        next
          ? workspaceAutomationPreviewPath(workspaceSlug, {
              ...historySelection,
              historyBefore: next.recordedAt,
              historyBeforeId: next.id,
            })
          : undefined
      }
    />
  ) : null;
  const revisionLabel = automation
    ? automation.revision.id === automation.draftRevisionId &&
      automation.draftRevisionId !== automation.publishedRevisionId
      ? `saved draft · Revision ${automation.revision.revision}`
      : `Revision ${automation.revision.revision}`
    : "";
  const dryRun =
    automation && definition ? (
      <Suspense fallback={loadingSheet("Loading dry run…")}>
        <SampleForRevision
          key={automation.revision.id}
          automationId={automation.automationId}
          definition={definition}
          schedule={selectedSchedule}
          endpoint={automationDryRunApiPath(workspaceId, factoryId, automation.automationId)}
          revisionId={automation.revision.id}
          revisionLabel={revisionLabel}
          repositories={repositories}
          savedRepositoryName={revisionNames?.repository}
        />
      </Suspense>
    ) : null;
  const schedulePanel =
    automation && definition?.trigger.kind === "schedule" && selectedSchedule ? (
      <Suspense fallback={loadingSheet("Loading scheduled times…")}>
        <SavedSchedule
          key={automation.revision.id}
          schedule={selectedSchedule}
          tagline={
            editMode
              ? `Saved draft · Revision ${automation.revision.revision}`
              : `Revision ${automation.revision.revision}`
          }
          timeZone={definition.trigger.timeZone}
        />
      </Suspense>
    ) : null;
  const viewPublished =
    automation?.publishedRevisionId && automation.revision.id !== automation.publishedRevisionId ? (
      <ButtonLink
        className="ui-button"
        href={workspaceAutomationPreviewPath(workspaceSlug, {
          ...pageSelection,
          automation: automation.automationId,
          revision: automation.publishedRevisionId,
        })}
      >
        View published revision
      </ButtonLink>
    ) : null;
  const editLink =
    automation && !automation.archivedAt && !editMode ? (
      <ButtonLink
        className="ui-button"
        href={workspaceAutomationPreviewPath(workspaceSlug, {
          ...pageSelection,
          automation: automation.automationId,
        })}
      >
        {automation.draftRevisionId !== automation.publishedRevisionId
          ? "Edit draft"
          : "Edit automation"}
      </ButtonLink>
    ) : null;
  const live = statusSection || historySection;

  let body: ReactNode;
  if (editMode) {
    body = (
      <AutomationEditor
        key={automation?.automationId ?? factoryId}
        workspaceId={workspaceId}
        workspaceSlug={workspaceSlug}
        factoryId={factoryId}
        afterId={query.afterId}
        revisionSelected={query.revision !== undefined}
        initial={automation ?? undefined}
        setup={setup?.options ?? null}
        setupFailed={setup?.failed ?? false}
        setupHref={
          canDiscover
            ? workspaceFactoryDefinitionPath(workspaceSlug, { factory: factoryId })
            : undefined
        }
        savedRepositoryName={revisionNames?.repository}
        savedNames={revisionNames}
        published={
          published
            ? {
                id: published.revision.id,
                revision: published.revision.revision,
                definition: published.revision.definition,
                paused: control ? control.paused : null,
              }
            : null
        }
        schedulePreview={schedulePanel}
        dryRun={dryRun}
        live={
          live ? (
            <>
              {statusSection}
              {historySection}
            </>
          ) : null
        }
        historyBadge={waiting ? `${waiting} waiting` : undefined}
      />
    );
  } else if (automation && definition) {
    const kind =
      automation.revision.id === automation.publishedRevisionId
        ? "Published"
        : automation.revision.id === automation.draftRevisionId
          ? "Draft"
          : "Historical";
    const liveStatus =
      control && activeRevision
        ? control.paused
          ? automationStatuses.paused
          : automationStatuses.enabled
        : null;
    const viewed = (
      <>
        <PinnedBar>
          <PinnedStatus
            items={[
              {
                label: "Viewing",
                value: (
                  <>
                    <span>
                      Revision {automation.revision.revision} · {kind}
                    </span>
                    {kind === "Published" && liveStatus ? (
                      <Status compact label={liveStatus.label} value={liveStatus.value} />
                    ) : null}
                    {automation.archivedAt ? (
                      <Status
                        compact
                        label={automationStatuses.archived.label}
                        value={automationStatuses.archived.value}
                      />
                    ) : null}
                  </>
                ),
              },
              ...(kind !== "Published"
                ? [
                    {
                      label: "Published",
                      tone: published ? ("default" as const) : ("muted" as const),
                      value: published ? (
                        <>
                          <Link
                            className="text-accent underline underline-offset-2"
                            href={workspaceAutomationPreviewPath(workspaceSlug, {
                              ...pageSelection,
                              automation: automation.automationId,
                              revision: published.revision.id,
                            })}
                          >
                            Revision {published.revision.revision}
                          </Link>
                          {liveStatus ? (
                            <Status compact label={liveStatus.label} value={liveStatus.value} />
                          ) : null}
                        </>
                      ) : automation.archivedAt ? (
                        "Archived"
                      ) : automation.publishedRevisionId ? (
                        "Couldn’t load the published revision"
                      ) : (
                        "Not published"
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </PinnedBar>
        <div className="mt-8 min-w-0 space-y-10">
          <ContentSection
            description="The saved settings of this revision. Read-only."
            headingId="automation-settings-h"
            id="automation-settings"
            title={`Revision ${automation.revision.revision} settings`}
          >
            {revisionNames ? (
              <AutomationRevisionSummary
                trigger={definition.trigger}
                filters={definition.filters}
                target={definition.target}
                grantVersion={definition.executionGrant.version}
                names={revisionNames}
              />
            ) : (
              <p className="ui-sheet p-4 text-sm text-danger sm:p-5" role="alert">
                Couldn’t load this revision’s settings. Refresh this page to try again.
              </p>
            )}
            {schedulePanel}
          </ContentSection>
          <ContentSection
            description={automationDryRunDescription(
              definition.trigger.kind === "schedule",
              "this revision",
            )}
            headingId="automation-dry-run-h"
            id="automation-dry-run"
            title="Dry run"
          >
            {dryRun}
          </ContentSection>
          {statusSection}
          {historySection}
        </div>
      </>
    );
    const groups: OnThisPageGroup[] = [
      {
        label: "Revision",
        items: [
          { id: "automation-settings", label: "Settings" },
          { id: "automation-dry-run", label: "Dry run" },
        ],
      },
      {
        label: "Live",
        items: [
          ...(statusSection ? [{ id: "automation-status", label: "Status" }] : []),
          {
            id: "automation-event-history",
            label: "Event history",
            badge: waiting ? { tone: "neutral" as const, text: `${waiting} waiting` } : undefined,
          },
        ],
      },
    ];
    body = live ? (
      <SectionNavLayout nav={<OnThisPage groups={groups} />}>{viewed}</SectionNavLayout>
    ) : (
      viewed
    );
  }

  return inFactory(
    <AutomationDraftNavigation
      key={JSON.stringify([workspaceId, factoryId, query, automation?.automationId, editMode])}
    >
      {picker}
      <PageContainer className={editMode || live ? PAGE_WIDTH_WITH_NAV : undefined}>
        <PageHeader
          title={definition?.name ?? "New automation"}
          className="mb-6 sm:mb-7"
          eyebrow={<BackLink href={listHref}>Back to automations</BackLink>}
          eyebrowAsPlain
          actionsRightOnDesktop
          actions={editMode ? viewPublished : editLink}
        />
        <AutomationLinearCatalog
          key={`${workspaceId}:${factoryId}:${canDiscover}`}
          canDiscover={canDiscover}
          endpoint={`/api/workspaces/${workspaceId}/factories/${factoryId}/connectors`}
          connectorsHref={workspaceConnectorsPath(workspaceSlug, { factory: factoryId })}
          revisionUsesLinear={linearFilters !== null}
          savedIds={{
            state: linearFilters?.stateIds ?? [],
            team: linearFilters?.teamIds ?? [],
            project: linearFilters?.projectIds ?? [],
          }}
        >
          {body}
        </AutomationLinearCatalog>
      </PageContainer>
    </AutomationDraftNavigation>,
  );
}
