import Link from "next/link";
import type { ReactNode } from "react";

import { Freshness } from "@/components/insights/filter-bar";
import {
  formatCompact,
  formatCount,
  formatDurationMs,
  formatUsd,
  formatUtcDateTime,
  formatUtcDay,
  formatUtcTime,
} from "@/components/insights/format";
import { Legend, type LegendItem } from "@/components/insights/legend";
import { NextSteps, type NextStep } from "@/components/insights/lists";
import { Meter, SegmentBar } from "@/components/insights/marks";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Timeline, type TimelineLane, type TimelineTick } from "@/components/insights/timeline";
import { Verdict, type VerdictTone } from "@/components/insights/verdict";
import { ExecutionProfileFields } from "@/components/shared/execution-profile-fields";
import { TimeDisplay } from "@/components/shared/time-display";
import { BackLink } from "@/components/ui/back-link";
import { ButtonLink } from "@/components/ui/button";
import {
  ContentSection,
  PAGE_WIDTH_WITH_NAV,
  SectionNavLayout,
} from "@/components/ui/page-sections";
import { OnThisPage, type OnThisPageItem } from "@/components/ui/page-sections-client";
import {
  MetadataItem,
  MetadataList,
  PageContainer,
  PageHeader,
  PageSection,
} from "@/components/ui/page-shell";
import { Status, agentRunStatusValue } from "@/components/ui/status";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import { WorkflowInspectionDisclosure } from "@/features/factory-workflows/workflow-inspection-disclosure";
import { ArtifactEvidenceInspector } from "@/features/wallie/artifact-evidence-inspector";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import type {
  RunInspectorArtifact,
  RunInspectorBudget,
  RunInspectorCredential,
  RunInspectorContext,
  RunInspectorExecutionProfile,
  RunInspectorMcpManifest,
  RunInspectorRoutingDecision,
  RunInspectorSkills,
  RunTranscriptCoverage,
} from "@/features/wallie/run-inspector-data";
import { RunRoutingDecisionInspection } from "@/features/wallie/run-inspector-routing";
import { RunContextInspection } from "@/features/wallie/run-context-inspection";
import { PhoneFold } from "@/features/wallie/run-inspector-fold";
import { LiveRunDuration } from "@/features/wallie/run-live-duration";
import { RunsListRefresh } from "@/features/wallie/runs-list-filters";
import {
  RUN_PROVIDER_LABELS,
  isRunActive,
  runCatalogCostCell,
  runDurationMs,
  runStatusLabel,
} from "@/features/wallie/runs-list-state";
import type { RunInspectorNames } from "@/features/wallie/run-inspector-names";
import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";
import { factorySettingsPath, workspaceAgentDetailPath, workspaceRunsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import styles from "./run-record.module.css";

type Recovery = NonNullable<ReturnType<typeof recoveryNotice>>;

export function RunInspector({
  run,
  archivedFactory = false,
  artifact,
  budget,
  canOpenRoutingPolicy = false,
  credential: credentialRead,
  executionProfile,
  executionProfileAttempt,
  frozenContext,
  memoryProposalHref,
  mcp: mcpRead,
  routingDecision,
  skills,
  workspaceId,
  workspaceSlug,
  initialNow,
  benchmarkCapture,
  evaluations,
  transcript,
  transcriptCoverage = null,
  workflowInspection,
  returnTo,
  newerRunHref,
  names,
}: {
  run: WorkspaceRunCatalogItem;
  archivedFactory?: boolean;
  artifact: RunInspectorArtifact;
  budget?: RunInspectorBudget;
  canOpenRoutingPolicy?: boolean;
  credential?: RunInspectorCredential | "unavailable" | null;
  executionProfile?: RunInspectorExecutionProfile;
  executionProfileAttempt?: number;
  frozenContext?: RunInspectorContext;
  memoryProposalHref?: string | null;
  mcp?: RunInspectorMcpManifest | "unavailable" | null;
  routingDecision?: RunInspectorRoutingDecision;
  skills: RunInspectorSkills;
  workspaceId: string;
  workspaceSlug: string;
  initialNow: string;
  benchmarkCapture?: ReactNode;
  evaluations?: ReactNode;
  transcript: ReactNode;
  transcriptCoverage?: RunTranscriptCoverage;
  workflowInspection?: WorkflowInspectionHeader;
  returnTo?: { href: string; label: string };
  newerRunHref?: string;
  names?: RunInspectorNames;
}) {
  const credential = credentialRead === "unavailable" ? null : credentialRead;
  const mcp = mcpRead === "unavailable" ? null : mcpRead;
  const recovery = recoveryNotice(run, archivedFactory, newerRunHref);
  const cause =
    run.status === "error"
      ? (run.failure?.cause ?? "This attempt stopped without a recorded cause.")
      : run.status === "canceled"
        ? "This attempt was canceled."
        : null;
  const recorded = executionProfile?.kind === "recorded" ? executionProfile.profile : null;
  const currentProfile =
    executionProfileAttempt === undefined || executionProfileAttempt === run.attemptCount;
  const harness = RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider;
  const ranWith =
    currentProfile && recorded
      ? `${RUN_PROVIDER_LABELS[recorded.provider]} · ${recorded.model}`
      : `${harness} · ${run.modelName}`;
  const showRanWith = routingDecision?.kind !== "recorded" || !run.startedAt;
  const success = run.status === "success";
  const showNextSteps = Boolean(cause || recovery);
  // A failed or canceled attempt answers "why did it stop" before what it used.
  const nextStepsFirst = Boolean(cause);
  const nextStepsNav: OnThisPageItem[] = showNextSteps
    ? [{ id: "next-steps", label: cause ? "Why it stopped, what next" : "What to do next" }]
    : [];
  const nav: OnThisPageItem[] = [
    ...(nextStepsFirst ? nextStepsNav : []),
    { id: "what-happened", label: "What happened" },
    ...(budget ? [{ id: "budget", label: "Budget" }] : []),
    ...(success && evaluations ? [{ id: "scorer-evaluations", label: "Scorer evaluations" }] : []),
    ...(nextStepsFirst ? [] : nextStepsNav),
    { id: "run-transcript", label: "Transcript" },
    { id: "recorded-configuration", label: "Recorded configuration" },
  ];
  const nextSteps = showNextSteps ? (
    <RunNextSteps
      archivedFactory={archivedFactory}
      budget={budget}
      cause={cause}
      newerRunHref={newerRunHref}
      now={initialNow}
      recovery={recovery}
      run={run}
      workspaceSlug={workspaceSlug}
    />
  ) : null;
  const usage = usageTiles(run, transcriptCoverage, initialNow);

  return (
    <PageContainer className={cn("pt-5 sm:pt-10", PAGE_WIDTH_WITH_NAV)}>
      <PageHeader
        actions={benchmarkCapture}
        actionsRightOnDesktop
        className="mb-4"
        description={
          <>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                {run.stageName ?? "Session run"} ·{" "}
                {run.stageOrdinal === null ? (
                  <TimeDisplay initialNow={initialNow} value={run.createdAt} />
                ) : (
                  `Attempt ${run.stageOrdinal}`
                )}
              </span>
              <span className="max-sm:basis-full">
                <span className="max-sm:hidden">· </span>Session #{run.sessionNumber} ·{" "}
                {run.startedAt ? `started ${formatUtcDateTime(run.startedAt)}` : "not started"}
              </span>
              <Status
                className="max-sm:order-first"
                compact
                label={runStatusLabel(run)}
                value={agentRunStatusValue(run.status)}
              />
              {showRanWith ? <span className={TAG_CLASS}>{ranWith}</span> : null}
            </span>
            {archivedFactory ? (
              <span className="mt-1.5 block font-medium">
                Archived factory · Read-only run history
              </span>
            ) : null}
          </>
        }
        eyebrow={
          <BackLink
            className="min-h-11 rounded-content hover:text-foreground sm:min-h-8"
            href={returnTo?.href ?? workspaceRunsPath(workspaceSlug)}
          >
            {returnTo?.label ?? "Back to runs"}
          </BackLink>
        }
        eyebrowAsPlain
        title={
          <h1 className="type-display [overflow-wrap:anywhere] max-sm:text-[22px] max-sm:leading-7">
            {run.sessionTitle}
          </h1>
        }
        titleAsChild
      />
      <RunCaptureState run={run} />

      <SectionNavLayout
        nav={
          // Below sm the section folds name themselves, so the anchor strip is not needed.
          <div className="max-sm:hidden">
            <OnThisPage groups={[{ label: "On this page", items: nav }]} />
          </div>
        }
      >
        <div className="space-y-8 max-sm:space-y-4">
          <RunVerdict
            archivedFactory={archivedFactory}
            artifact={artifact}
            now={initialNow}
            recovery={recovery}
            run={run}
          />
          {nextStepsFirst ? nextSteps : null}
          <RunUsageStrip tiles={usage} />
          <PhoneFold summary={whatHappenedSummary(run)} title="What happened">
            <RunWhatHappened now={initialNow} run={run} tiles={usage} />
          </PhoneFold>
          {budget ? (
            <PhoneFold summary={budgetSummary(budget)} title="Budget">
              <RunBudget budget={budget} run={run} workspaceSlug={workspaceSlug} />
            </PhoneFold>
          ) : null}
          {success ? evaluations : null}
          {nextStepsFirst ? null : nextSteps}

          <section
            aria-label="Transcript and evidence"
            className={cn("ui-sheet", styles.recordBody)}
          >
            <div id="run-transcript" className={styles.anchor} tabIndex={-1}>
              <PhoneFold
                bodyClassName={styles.recordCard}
                summary={transcriptSummary(run, transcriptCoverage)}
                title="Transcript"
              >
                {transcript}
              </PhoneFold>
            </div>
            <section
              aria-labelledby="run-evidence-heading"
              className={cn(styles.anchor, styles.evidence, "px-4 py-4 sm:px-5")}
              id="run-evidence"
              tabIndex={-1}
            >
              <PhoneFold
                bodyClassName={cn(styles.recordCard, "max-sm:p-4")}
                summary="Artifacts, screenshots, recordings"
                title="Evidence"
              >
                <h2 className="type-section-title mb-1" id="run-evidence-heading">
                  Evidence
                </h2>
                <ArtifactEvidenceInspector
                  source={{
                    kind: "run",
                    workspaceId,
                    runId: run.id,
                    sessionId: run.sessionId,
                    artifactId: artifact.kind === "available" ? artifact.id : null,
                  }}
                />
              </PhoneFold>
            </section>
          </section>

          <PhoneFold
            summary={configurationSummary({
              executionProfile,
              frozenContext,
              routingDecision,
              skills,
            })}
            title="Recorded configuration"
          >
            <RecordedConfiguration
              credentialUnavailable={credentialRead === "unavailable"}
              executionProfile={executionProfile}
              executionProfileAttempt={executionProfileAttempt}
              frozenContext={frozenContext}
              mcp={mcpRead}
              names={names}
              routingDecision={routingDecision}
              skills={skills}
              workflow={Boolean(workflowInspection)}
            />
          </PhoneFold>

          {routingDecision?.kind === "recorded" ? (
            <RunRoutingDecisionInspection
              canOpenPolicy={canOpenRoutingPolicy}
              names={names}
              result={routingDecision}
              execution={run.startedAt ? { name: run.modelName, provider: harness } : undefined}
              workspaceSlug={workspaceSlug}
            />
          ) : null}

          {frozenContext?.kind === "recorded" && (
            <RunContextInspection
              result={frozenContext}
              workspaceSlug={workspaceSlug}
              initialNow={initialNow}
              memoryProposalHref={memoryProposalHref}
            />
          )}

          {recorded && (
            <PageSection anchorId="execution-profile" title="Execution profile">
              <div className="ui-sheet space-y-2 px-4 py-5 sm:px-5">
                {executionProfileAttempt !== undefined ? (
                  <p className="type-secondary text-muted">
                    Recorded job attempt {executionProfileAttempt}
                  </p>
                ) : null}
                <p className="mb-3 text-xs text-muted">
                  Agent and member names are current. IDs and revisions are from this attempt.
                </p>
                <MetadataList>
                  <ExecutionProfileFields profile={recorded} />
                  <MetadataItem
                    label="Worker runtime"
                    value={recorded.workerRuntime === "node" ? "Node.js" : "Workerd"}
                  />
                  {!recorded.definitionRevisionId ? (
                    <MetadataItem label="Factory definition" value="Legacy configuration" />
                  ) : null}
                  <MetadataItem
                    label="Implementation agent"
                    value={
                      recorded.agentId
                        ? (names?.agents[recorded.agentId] ?? "Recorded agent unavailable")
                        : "Not recorded"
                    }
                  />
                  <MetadataItem
                    label="Agent prompt revision"
                    value={
                      recorded.agentId &&
                      recorded.promptRevisionId &&
                      names?.promptRevisionNumber ? (
                        <Link
                          className="text-foreground underline underline-offset-4"
                          href={workspaceAgentDetailPath(workspaceSlug, recorded.agentId, {
                            factory: recorded.factoryId,
                            revision: recorded.promptRevisionId,
                          })}
                          prefetch={false}
                        >
                          Open prompt revision {names.promptRevisionNumber}
                        </Link>
                      ) : recorded.promptRevisionId ? (
                        "Recorded revision unavailable"
                      ) : (
                        "Not recorded"
                      )
                    }
                  />
                  <MetadataItem
                    label="Invoking member"
                    value={
                      recorded.invokingMemberId
                        ? (names?.members[recorded.invokingMemberId] ??
                          "Member details unavailable")
                        : "Not recorded"
                    }
                  />
                  {recorded.triggeredByMemberId &&
                    recorded.triggeredByMemberId !== recorded.invokingMemberId && (
                      <MetadataItem
                        label="Triggered by"
                        value={
                          names?.members[recorded.triggeredByMemberId] ??
                          "Member details unavailable"
                        }
                      />
                    )}
                  {recorded.authority.kind === "human" ? (
                    <MetadataItem
                      label="Credential owner"
                      value={
                        names?.members[recorded.authority.memberId] ?? "Member details unavailable"
                      }
                    />
                  ) : recorded.authority.kind === "service" ? (
                    <>
                      <MetadataItem
                        label="Execution grant"
                        value={`Service execution grant · Version ${recorded.authority.grantVersion}`}
                      />
                      {credential && currentProfile ? (
                        <RunCredentialFields
                          credential={credential}
                          initialNow={initialNow}
                          principalName={names?.principals[credential.servicePrincipalId]}
                        />
                      ) : (
                        <>
                          <MetadataItem
                            label="Credential owner"
                            value={
                              names?.principals[recorded.authority.servicePrincipalId] ??
                              "Service principal details unavailable"
                            }
                          />
                          <MetadataItem
                            label="Service credential binding"
                            value="Recorded service binding"
                          />
                        </>
                      )}
                    </>
                  ) : (
                    <MetadataItem label="Credential authority" value="Not recorded" />
                  )}
                </MetadataList>
              </div>
            </PageSection>
          )}

          {credential && (!currentProfile || recorded?.authority.kind !== "service") ? (
            <PageSection anchorId="service-credential" title="Service credential">
              <div className="ui-sheet px-4 py-4 sm:px-5">
                <MetadataList>
                  <RunCredentialFields
                    credential={credential}
                    initialNow={initialNow}
                    principalName={names?.principals[credential.servicePrincipalId]}
                  />
                </MetadataList>
              </div>
            </PageSection>
          ) : null}

          {skills.kind === "recorded" && skills.revisions.length ? (
            <RunSkillRevisions revisions={skills.revisions} />
          ) : null}

          {mcp && mcp.manifest.servers.length > 0 && (
            <PageSection
              anchorId="mcp-manifest"
              title={mcp.kind === "planned" ? "Planned MCP manifest" : "Pinned MCP manifest"}
            >
              <ul className="ui-sheet divide-y divide-border">
                {mcp.manifest.servers.map((server) => (
                  <li key={server.serverId} className="space-y-2 p-4">
                    <p className="font-medium">
                      {server.serverSlug} · Revision {server.revisionNumber}
                    </p>
                    <MetadataList>
                      <MetadataItem
                        label="Approved operations"
                        value={server.operations.join(", ")}
                      />
                      <MetadataItem
                        label="Endpoint"
                        copyValue={server.endpoint}
                        monospace={false}
                      />
                      {server.auth.kind === "bearer" && (
                        <MetadataItem
                          label="Credential binding"
                          copyLabel="Binding ID"
                          copyValue={server.auth.secretBindingId}
                        />
                      )}
                    </MetadataList>
                  </li>
                ))}
              </ul>
            </PageSection>
          )}

          {workflowInspection ? (
            <div className="ui-sheet scroll-mt-8 px-4 sm:px-5" id="workflow">
              <WorkflowInspectionDisclosure
                key={run.id}
                header={workflowInspection}
                initialNow={initialNow}
                readOnly={archivedFactory}
                workspaceSlug={workspaceSlug}
              />
            </div>
          ) : null}
          {success ? null : evaluations}
        </div>
      </SectionNavLayout>
    </PageContainer>
  );
}

const TAG_CLASS =
  "type-annotation rounded-full border border-border px-2 py-0.5 text-muted [overflow-wrap:anywhere]";

function plural(count: number, one: string, many = `${one}s`) {
  return count === 1 ? one : many;
}

/** What the capture and usage records say about how complete this page is. */
function RunCaptureState({ run }: { run: WorkspaceRunCatalogItem }) {
  const active = isRunActive(run.status);
  const usage =
    run.status === "queued"
      ? "Not started."
      : run.usage.finalized
        ? "Usage is final."
        : active
          ? "Usage is still being reported."
          : "Usage is not final.";
  const { transcript } = run;
  const capture = transcript.expiredAt
    ? "The transcript expired under the workspace retention policy."
    : transcript.captureInterrupted
      ? "Transcript capture was interrupted."
      : transcript.captureEnded
        ? "Transcript capture ended."
        : active
          ? "The transcript updates live."
          : run.status === "queued"
            ? null
            : transcript.hasEvents
              ? "Transcript capture is incomplete."
              : "No transcript was recorded.";
  const warn =
    transcript.captureInterrupted ||
    (!active && run.status !== "queued" && !transcript.captureEnded && !transcript.expiredAt);
  return (
    <Freshness
      action={<RunsListRefresh variant="link" />}
      // On phones the text wraps beside Refresh instead of pushing it onto a line of its own.
      className="mb-6 border-b border-border pb-3 max-sm:mb-4 max-sm:flex-nowrap max-sm:pb-2"
      tone={warn ? "warn" : "good"}
    >
      {[usage, capture].filter(Boolean).join(" ")}
    </Freshness>
  );
}

function durationText(run: WorkspaceRunCatalogItem, now: string) {
  const ms = runDurationMs(run, now);
  return ms === null ? null : formatDurationMs(ms, { style: "precise" });
}

function RunVerdict({
  run,
  artifact,
  recovery,
  archivedFactory,
  now,
}: {
  run: WorkspaceRunCatalogItem;
  artifact: RunInspectorArtifact;
  recovery: Recovery | null;
  archivedFactory: boolean;
  now: string;
}) {
  const duration = durationText(run, now);
  const retryAt =
    run.recovery?.queue.state === "retry_scheduled" ? run.recovery.queue.scheduledAt : null;
  const retry = retryAt ? ` A retry is scheduled for ${formatUtcDateTime(retryAt)}.` : "";
  const quietMs =
    run.recovery?.activity.state === "stale" && run.recovery.activity.observedAt
      ? Math.max(0, Date.parse(now) - Date.parse(run.recovery.activity.observedAt))
      : null;
  const session = (
    <ButtonLink
      className={artifact.kind === "available" ? "ui-button" : "ui-button-primary"}
      href={run.sessionRunHref}
      prefetch={false}
    >
      Open session #{run.sessionNumber}
    </ButtonLink>
  );
  const artifactSentence =
    artifact.kind === "none"
      ? "No artifact was accepted."
      : artifact.kind === "unrecorded"
        ? "An exact artifact link was not recorded for this run."
        : artifact.kind === "unavailable"
          ? "Artifact details could not be loaded."
          : null;
  const showArtifact = artifact.kind !== "none" || run.status === "success";
  const sessionActions = archivedFactory
    ? "This factory is archived, so the history here is read-only."
    : "Retry, cancel and recovery actions are in the session.";

  let tone: VerdictTone = "neutral";
  let headline: string;
  let detail: ReactNode = showArtifact ? artifactSentence : null;
  if (run.status === "success") {
    tone = "good";
    headline = `Completed${duration ? ` in ${duration}` : ""}${
      artifact.kind === "available"
        ? ` and produced ${artifact.stageSlug} · Version ${artifact.version}.`
        : "."
    }`;
  } else if (run.status === "error") {
    tone = "bad";
    headline = run.interrupted
      ? `Interrupted${duration ? ` after ${duration}` : ""}.${retry}`
      : `Failed${duration ? ` after ${duration}` : ""}: ${(
          run.failure?.categoryLabel ?? "cause not recorded"
        ).toLowerCase()}.${retry}`;
    detail = [showArtifact ? artifactSentence : null, sessionActions].filter(Boolean).join(" ");
  } else if (run.status === "canceled") {
    headline = run.startedAt
      ? `Canceled${duration ? ` after ${duration}` : ""}.`
      : "Canceled before it started.";
    detail = [showArtifact ? artifactSentence : null, sessionActions].filter(Boolean).join(" ");
  } else if (run.status === "queued") {
    headline = `Queued ${formatDurationMs(Math.max(0, Date.parse(now) - Date.parse(run.createdAt)))} ago; it has not started.`;
  } else if (quietMs !== null) {
    tone = "warn";
    headline = `Running${duration ? ` for ${duration}` : ""}; no activity saved for ${formatDurationMs(quietMs)}.`;
    detail = `The worker may still be running.${
      archivedFactory ? "" : " Check the session before acting."
    }`;
  } else {
    headline = `Running${duration ? ` for ${duration}` : ""}.`;
    detail = recovery?.title === "Publishing saved output" ? recovery.description : detail;
  }
  return (
    <Verdict
      action={
        artifact.kind === "available" && run.status === "success" ? (
          <>
            <ButtonLink className="ui-button-primary" href={artifact.href} prefetch={false}>
              {artifact.stageSlug} · Version {artifact.version}
            </ButtonLink>
            {session}
          </>
        ) : (
          session
        )
      }
      detail={detail || undefined}
      headline={headline}
      tone={tone}
    />
  );
}

type UsageTile = { label: string; note?: ReactNode; value: string | null };

/** The four numbers this attempt used, shared by the desktop tiles and the phone strip. */
function usageTiles(
  run: WorkspaceRunCatalogItem,
  coverage: RunTranscriptCoverage,
  now: string,
): UsageTile[] {
  const active = isRunActive(run.status);
  const queued = run.status === "queued";
  const harness = RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider;
  const duration = durationText(run, now);
  const { inputTokens, outputTokens, tokenProvenance, finalized } = run.usage;
  const tokensKnown =
    inputTokens !== null && outputTokens !== null && tokenProvenance !== "unavailable";
  const cost = runCatalogCostCell(run);
  const notReported = active ? "Not reported yet." : null;
  return [
    {
      label: "Duration",
      note:
        run.startedAt && !run.finishedAt && active ? (
          <>
            As of page load. Running for{" "}
            <LiveRunDuration initialNow={now} startedAt={run.startedAt} style="precise" /> since{" "}
            {formatUtcDateTime(run.startedAt)}.
          </>
        ) : run.startedAt ? (
          `${formatUtcDateTime(run.startedAt)} to ${
            run.finishedAt
              ? formatUtcDay(run.finishedAt) === formatUtcDay(run.startedAt)
                ? `${formatUtcTime(run.finishedAt)} UTC`
                : formatUtcDateTime(run.finishedAt)
              : "not recorded"
          }`
        ) : (
          `Queued ${formatUtcDateTime(run.createdAt)}`
        ),
      value: run.startedAt ? duration : "Not started",
    },
    {
      label: "Tokens",
      note: tokensKnown
        ? `${inputTokens.toLocaleString("en-US")} in · ${outputTokens.toLocaleString("en-US")} out · ${tokenProvenance}${finalized ? "" : " · Not final"}`
        : (notReported ?? (queued ? undefined : `${harness} did not report tokens for this run.`)),
      value: tokensKnown
        ? formatCompact(inputTokens + outputTokens)
        : queued
          ? "Not started"
          : null,
    },
    {
      label: "Cost",
      note: cost.known
        ? `${run.usage.costProvenance}${finalized ? "" : " · Not final"}`
        : (notReported ??
          (queued ? undefined : `${harness} did not report cost for this run. This is not $0.`)),
      value: cost.known ? cost.value : queued ? "Not started" : null,
    },
    {
      label: "Tool calls",
      note: coverage
        ? `${formatCount(coverage.toolResults)} ${plural(coverage.toolResults, "result")}${
            coverage.unresolvedToolCalls
              ? ` · ${formatCount(coverage.unresolvedToolCalls)} never returned`
              : ""
          }`
        : active || queued
          ? "Counted when transcript capture ends. Refresh to update."
          : "No tool counts were recorded when this page loaded.",
      value: coverage ? formatCount(coverage.toolCalls) : queued ? "Not started" : null,
    },
  ];
}

/**
 * Phones only: the four usage numbers in one strip, so they sit above the fold.
 * Unknown amounts say "Unavailable", never zero; their notes are in What happened.
 */
function RunUsageStrip({ tiles }: { tiles: readonly UsageTile[] }) {
  return (
    <div aria-label="Attempt summary" className="sm:hidden" role="group">
      <dl className="ui-sheet grid grid-cols-2 min-[380px]:grid-cols-4 min-[380px]:divide-x min-[380px]:divide-border">
        {tiles.map((tile) => (
          <div className="min-w-0 px-2.5 py-2" key={tile.label}>
            <dt className="type-label text-muted">{tile.label}</dt>
            <dd
              className={cn(
                "mt-0.5 truncate",
                tile.value === null
                  ? "text-xs leading-5 text-muted"
                  : "font-mono text-[13px] font-medium leading-5 tabular-nums text-foreground",
              )}
            >
              {tile.value ?? "Unavailable"}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RunWhatHappened({
  run,
  tiles,
  now,
}: {
  run: WorkspaceRunCatalogItem;
  tiles: readonly UsageTile[];
  now: string;
}) {
  return (
    <ContentSection
      description="This attempt from queue to end, on one time axis."
      headingId="what-happened-heading"
      id="what-happened"
      title="What happened"
    >
      <div className="ui-sheet">
        <div className="max-sm:hidden">
          <StatTiles label="What this attempt used">
            {tiles.map((tile) => (
              <StatTile key={tile.label} label={tile.label} note={tile.note} value={tile.value} />
            ))}
          </StatTiles>
        </div>
        {/* Phones show the numbers in the strip above; here they get their explanations. */}
        <dl className="divide-y divide-border sm:hidden">
          {tiles.map((tile) =>
            tile.note ? (
              <div className="space-y-0.5 px-4 py-3" key={tile.label}>
                <dt className="type-label text-foreground">{tile.label}</dt>
                <dd className="text-xs leading-4 text-muted">{tile.note}</dd>
              </div>
            ) : null,
          )}
        </dl>
        <RunTimeline now={now} run={run} />
      </div>
    </ContentSection>
  );
}

function whatHappenedSummary(run: WorkspaceRunCatalogItem) {
  return run.startedAt ? `Started ${formatUtcDateTime(run.startedAt)}` : "Not started";
}

function budgetSummary(budget: RunInspectorBudget) {
  if (budget.kind !== "recorded")
    return budget.kind === "unrecorded" ? "No budget pinned" : "Couldn’t load";
  return budget.exhaustionCode ? "A limit was reached" : "Session limits";
}

function transcriptSummary(run: WorkspaceRunCatalogItem, coverage: RunTranscriptCoverage) {
  const { transcript } = run;
  const capture = transcript.expiredAt
    ? "Expired"
    : transcript.captureInterrupted
      ? "Capture interrupted"
      : transcript.captureEnded
        ? "Capture ended"
        : isRunActive(run.status)
          ? "Updates live"
          : run.status === "queued"
            ? "Not started"
            : transcript.hasEvents
              ? "Capture incomplete"
              : "Not recorded";
  return coverage
    ? `${formatCount(coverage.toolCalls)} ${plural(coverage.toolCalls, "tool call")} · ${capture.toLowerCase()}`
    : capture;
}

function configurationSummary({
  executionProfile,
  frozenContext,
  routingDecision,
  skills,
}: {
  executionProfile?: RunInspectorExecutionProfile;
  frozenContext?: RunInspectorContext;
  routingDecision?: RunInspectorRoutingDecision;
  skills: RunInspectorSkills;
}) {
  const kinds = [executionProfile?.kind, routingDecision?.kind, frozenContext?.kind, skills.kind];
  const known = kinds.filter((kind) => kind !== undefined);
  const recorded = known.filter((kind) => kind === "recorded").length;
  return recorded === 0 ? "Not recorded" : `${recorded} of ${known.length} recorded`;
}

function RunTimeline({ run, now }: { run: WorkspaceRunCatalogItem; now: string }) {
  const active = isRunActive(run.status);
  const open = active || run.status === "queued";
  const end = run.finishedAt ?? (open ? now : (run.lastActivityAt ?? now));
  const endMs = Date.parse(end);
  const threshold = run.recovery?.activity.thresholdMs ?? null;
  const lastMs = run.lastActivityAt ? Date.parse(run.lastActivityAt) : Number.NaN;
  const quietMs = Number.isFinite(lastMs) ? endMs - lastMs : null;
  const split =
    Boolean(run.startedAt) && threshold !== null && quietMs !== null && quietMs >= threshold;
  const span = (from: string, to: string) =>
    formatDurationMs(Math.max(0, Date.parse(to) - Date.parse(from)), { style: "precise" });
  const lanes: TimelineLane[] = [
    {
      key: "queued",
      label: "Queued",
      spans: [
        {
          start: run.createdAt,
          ...(run.startedAt ? { end: run.startedAt } : open ? {} : { end }),
          label: "Queued",
          tone: "idle",
        },
      ],
      value: span(run.createdAt, run.startedAt ?? end),
    },
  ];
  if (run.startedAt) {
    const workEnd = split && run.lastActivityAt ? run.lastActivityAt : end;
    lanes.push({
      key: "working",
      label: "Agent working",
      spans: [
        {
          start: run.startedAt,
          ...(split || !open ? { end: workEnd } : {}),
          label: "Agent working",
        },
      ],
      value: span(run.startedAt, workEnd),
    });
    if (split && run.lastActivityAt)
      lanes.push({
        key: "quiet",
        label: "No activity",
        spans: [
          {
            start: run.lastActivityAt,
            ...(open ? {} : { end }),
            label: "No activity",
            tone: open ? "warn" : "bad",
          },
        ],
        value: span(run.lastActivityAt, end),
      });
  }
  const markers: TimelineTick[] = [
    ...(run.startedAt
      ? [{ at: run.startedAt, label: `${formatUtcTime(run.startedAt)} started` }]
      : []),
    { at: end, label: `${formatUtcTime(end)} ${open ? "now" : "ended"}` },
  ];
  const legend: LegendItem[] = [
    { color: "muted", label: "Waiting", shape: "dot" },
    { color: 1, label: "Agent working", shape: "dot" },
    ...(split
      ? [
          {
            color: open ? ("warn" as const) : ("bad" as const),
            label: "No activity",
            shape: "dot" as const,
          },
        ]
      : []),
  ];
  return (
    <>
      {/* Phones drop the chart: its times are in the notes above, and its tick labels collide. */}
      <div className="space-y-3 border-t border-border px-4 py-4 max-sm:hidden sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h3 className="type-label text-foreground">
            Timeline of this attempt, {formatUtcDateTime(run.createdAt)}
          </h3>
          <Legend items={legend} label="Timeline key" />
        </div>
        <Timeline
          end={end}
          label="Timeline of this attempt"
          lanes={lanes}
          markers={markers}
          start={run.createdAt}
          ticks={[]}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5">
        <p className="type-annotation text-muted">
          {split && run.lastActivityAt && threshold !== null
            ? `The agent saved no activity after ${formatUtcTime(run.lastActivityAt)} UTC, longer than the ${formatDurationMs(threshold)} stall limit. `
            : ""}
          Times are UTC.
        </p>
        <a className="ui-link-action text-[13px]" href="#run-transcript">
          Jump to the transcript
        </a>
      </div>
    </>
  );
}

function RunBudget({
  budget,
  run,
  workspaceSlug,
}: {
  budget: RunInspectorBudget;
  run: WorkspaceRunCatalogItem;
  workspaceSlug: string;
}) {
  const settings = (
    <Link
      className="ui-link-action text-[13px]"
      href={factorySettingsPath(workspaceSlug, "execution-budgets")}
      prefetch={false}
    >
      Execution budgets
    </Link>
  );
  return (
    <ContentSection
      actions={budget.kind === "unavailable" ? undefined : settings}
      description={
        budget.kind === "recorded"
          ? `Limits belong to session #${run.sessionNumber}, not to one run. They were pinned from execution policy revision ${budget.policyRevision} when the session was created.`
          : `Limits belong to session #${run.sessionNumber}, not to one run.`
      }
      headingId="budget-heading"
      id="budget"
      title="Where the session’s budget went"
    >
      {budget.kind === "recorded" ? (
        <RecordedBudget budget={budget} run={run} />
      ) : (
        <div className="ui-sheet space-y-3 p-4 sm:p-5">
          <p className="font-medium text-foreground">
            {budget.kind === "unrecorded"
              ? "No execution budget was pinned to this session."
              : "Budget details couldn’t load."}
          </p>
          <p className="type-secondary text-muted">
            {budget.kind === "unrecorded"
              ? "Sessions created before execution budgets existed have no pinned limits."
              : "The limits still apply. Refresh to read them again."}
          </p>
          {budget.kind === "unavailable" ? <RunsListRefresh /> : null}
        </div>
      )}
    </ContentSection>
  );
}

function RecordedBudget({
  budget,
  run,
}: {
  budget: Extract<RunInspectorBudget, { kind: "recorded" }>;
  run: WorkspaceRunCatalogItem;
}) {
  const { limits } = budget;
  const harness = RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider;
  const split = (usage: { total: number; run: number | null }, scale: number) => [
    {
      label: "Other runs in this session",
      value: (usage.total - (usage.run ?? 0)) / scale,
      color: "muted" as const,
    },
    ...(usage.run === null
      ? []
      : [{ label: "This attempt", value: usage.run / scale, color: 1 as const }]),
  ];
  const elapsedLeft = Math.max(0, limits.maxExecutionMs - budget.elapsedMs.total);
  const repairsLeft = Math.max(0, limits.maxRepairAttempts - budget.repairAttemptsUsed);
  // A remaining amount is exact only when every run's usage is final and reported, and no limit
  // has been recorded as reached; otherwise admission can block whatever the subtraction says.
  // A finalized run can carry a reported provenance with no amount, so the reported count is
  // checked against the started runs as well.
  const headroom = (
    usage: { total: number; reportedRuns: number; unreported: boolean },
    limit: number,
    format: (value: number) => string,
  ) =>
    budget.exhaustionCode
      ? "Remaining not shown: a limit was reached"
      : usage.unreported
        ? "Remaining unknown: some usage was not reported"
        : !budget.usageFinal
          ? "Remaining unknown until usage is final"
          : usage.reportedRuns < budget.startedRuns
            ? "Remaining unknown: some usage is missing"
            : `${format(Math.max(0, limit - usage.total))} left`;
  const uncappedSplit = (
    usage: { total: number; run: number | null },
    format: (value: number) => string,
  ) => (
    <span className="type-secondary text-muted">
      {usage.run === null
        ? `This attempt not reported · other runs ${format(usage.total)}`
        : `This attempt ${format(usage.run)} · other runs ${format(usage.total - usage.run)}`}
    </span>
  );
  const unreported = (usage: { unreported: boolean; reportedRuns: number }, what: string) =>
    usage.unreported
      ? usage.reportedRuns
        ? `Some runs did not report ${what}; they are not counted.`
        : `${harness} did not report ${what} for this session’s runs.`
      : null;
  const rows: { key: string; name: string; sub: ReactNode; bar: ReactNode; value: ReactNode }[] = [
    {
      key: "time",
      name: "Execution time",
      sub: `${formatDurationMs(elapsedLeft)} left`,
      bar: (
        <SegmentBar
          format="dur"
          label="Execution time used"
          segments={split(budget.elapsedMs, 1000)}
          total={limits.maxExecutionMs / 1000}
        />
      ),
      value: `${formatDurationMs(budget.elapsedMs.total)} of ${formatDurationMs(limits.maxExecutionMs)}`,
    },
    {
      key: "tokens",
      name: "Tokens",
      sub:
        limits.maxTotalTokens === null
          ? "No token limit set"
          : headroom(budget.tokens, limits.maxTotalTokens, formatCompact),
      bar:
        budget.tokens.reportedRuns === 0 ? (
          <span className="type-secondary text-muted">{unreported(budget.tokens, "tokens")}</span>
        ) : limits.maxTotalTokens === null ? (
          uncappedSplit(budget.tokens, formatCompact)
        ) : (
          <SegmentBar
            format="tok"
            label="Tokens used"
            segments={split(budget.tokens, 1)}
            total={limits.maxTotalTokens}
          />
        ),
      value:
        budget.tokens.reportedRuns === 0
          ? "unavailable"
          : `${formatCompact(budget.tokens.total)}${budget.tokens.unreported ? "+" : ""}${
              limits.maxTotalTokens === null ? "" : ` of ${formatCompact(limits.maxTotalTokens)}`
            }`,
    },
    {
      key: "repairs",
      name: "Repair attempts",
      sub:
        limits.maxRepairAttempts === 0
          ? "Repairs are off for this session"
          : `${formatCount(repairsLeft)} left`,
      bar:
        limits.maxRepairAttempts === 0 ? null : (
          <Meter
            label="Repair attempts used"
            max={limits.maxRepairAttempts}
            tone={repairsLeft === 0 ? "warn" : "accent"}
            value={budget.repairAttemptsUsed}
          />
        ),
      value: `${formatCount(budget.repairAttemptsUsed)} of ${formatCount(limits.maxRepairAttempts)}`,
    },
    {
      key: "spend",
      name: "Spend",
      sub:
        limits.maxCostUsd === null
          ? "No spend limit set"
          : headroom(budget.costUsd, limits.maxCostUsd, formatUsd),
      bar:
        budget.costUsd.reportedRuns === 0 ? (
          <span className="type-secondary text-muted">{unreported(budget.costUsd, "cost")}</span>
        ) : limits.maxCostUsd === null ? (
          uncappedSplit(budget.costUsd, formatUsd)
        ) : (
          <SegmentBar
            format="usd"
            label="Spend"
            segments={split(budget.costUsd, 1)}
            total={limits.maxCostUsd}
          />
        ),
      value:
        budget.costUsd.reportedRuns === 0
          ? "unavailable"
          : `${formatUsd(budget.costUsd.total)}${budget.costUsd.unreported ? "+" : ""}${
              limits.maxCostUsd === null ? "" : ` of ${formatUsd(limits.maxCostUsd)}`
            }`,
    },
  ];
  return (
    <div className="ui-sheet">
      <div className="space-y-4 px-4 py-4 sm:px-5">
        {budget.exhaustionCode ? (
          <p className="type-secondary font-medium text-foreground">
            Wallie recorded that this session reached a limit:{" "}
            {budget.exhaustionCode.replaceAll("_", " ")}.
          </p>
        ) : null}
        <Legend
          items={[
            { color: "muted", label: "Other runs in this session", shape: "dot" },
            { color: 1, label: "This attempt", shape: "dot" },
          ]}
          label="Budget key"
        />
        <ul className="grid grid-cols-1 gap-y-4 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_max-content] sm:items-center sm:gap-x-4">
          {rows.map((row) => (
            <li className="grid grid-cols-subgrid gap-y-1.5 sm:col-span-3" key={row.key}>
              <span className="min-w-0">
                <span className="block text-[13px] text-foreground">{row.name}</span>
                <span className="block text-xs text-muted">{row.sub}</span>
              </span>
              <span className="min-w-0">{row.bar}</span>
              <span className="text-[13px] font-medium tabular-nums text-foreground sm:text-right">
                {row.value}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <p className="type-annotation border-t border-border px-4 py-3 text-muted sm:px-5">
        Execution time counts started-to-finished time of all {formatCount(budget.startedRuns)}{" "}
        started {plural(budget.startedRuns, "run")} in the session. Queue and review time do not
        count.
      </p>
    </div>
  );
}

function RunNextSteps({
  run,
  cause,
  recovery,
  budget,
  newerRunHref,
  archivedFactory,
  workspaceSlug,
  now,
}: {
  run: WorkspaceRunCatalogItem;
  now: string;
  cause: string | null;
  recovery: Recovery | null;
  budget?: RunInspectorBudget;
  newerRunHref?: string;
  archivedFactory: boolean;
  workspaceSlug: string;
}) {
  const harness = RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider;
  const threshold = run.recovery?.activity.thresholdMs ?? null;
  const gap =
    run.finishedAt && run.lastActivityAt
      ? Date.parse(run.finishedAt) - Date.parse(run.lastActivityAt)
      : null;
  const stalled = run.interrupted && threshold !== null && gap !== null && gap >= threshold;
  const items: NextStep[] = [];
  if (newerRunHref)
    items.push({
      key: "newer",
      title: "Open the newer attempt",
      detail: "The activity and outcome here still belong to this attempt.",
      action: (
        <ButtonLink className="ui-button px-3 py-1 text-xs" href={newerRunHref} prefetch={false}>
          Open newer attempt
        </ButtonLink>
      ),
    });
  if (
    !archivedFactory &&
    (run.status === "error" || run.status === "canceled" || recovery?.sessionAction)
  )
    items.push({
      key: "session",
      title: "Use the session’s recovery actions",
      detail: "Retry, cancel and recovery actions live in the session.",
      action: (
        <Link className="ui-link-action text-[13px]" href={run.sessionRunHref} prefetch={false}>
          Open session
        </Link>
      ),
    });
  if (budget?.kind === "recorded" && run.status === "error" && !archivedFactory) {
    const left = Math.max(0, budget.limits.maxExecutionMs - budget.elapsedMs.total);
    const repairs = Math.max(0, budget.limits.maxRepairAttempts - budget.repairAttemptsUsed);
    // A recorded limit blocks execution whatever the arithmetic says is left.
    const reached = budget.exhaustionCode?.replaceAll("_", " ");
    items.push({
      key: "budget",
      title: reached ? "A session limit was reached" : "Check that a retry can finish in time",
      detail: reached
        ? `Wallie recorded ${reached} for this session. Time or repairs left do not mean a retry will run.`
        : `${formatDurationMs(left)} of execution time and ${formatCount(repairs)} ${plural(repairs, "repair")} are left in this session.`,
      action: (
        <a className="ui-link-action text-[13px]" href="#budget">
          Budget
        </a>
      ),
    });
  }
  if (run.status === "error")
    items.push({
      key: "similar",
      title: "See whether this is a pattern",
      detail: `Failed runs on ${run.stageName ?? "this stage"} with ${harness}.`,
      action: (
        <Link
          className="ui-link-action text-[13px]"
          href={withFactoryQuery(
            workspaceRunsPath(workspaceSlug, {
              status: "error",
              stageId: run.stageId ?? undefined,
              provider: run.modelProvider,
            }),
            run.factoryId,
          )}
          prefetch={false}
        >
          Similar runs
        </Link>
      ),
    });
  return (
    <ContentSection
      headingId="next-steps-heading"
      id="next-steps"
      title={cause ? "Why it stopped, and what to do next" : "What to do next"}
    >
      <div className="ui-sheet grid min-w-0 md:grid-cols-2">
        <div className="min-w-0 space-y-4 p-4 sm:p-5">
          {cause ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="type-secondary font-semibold">Why it stopped</h3>
                {run.failure?.categoryLabel ? (
                  <span className={TAG_CLASS}>{run.failure.categoryLabel}</span>
                ) : null}
              </div>
              <p className="type-body text-foreground">{cause}</p>
              {stalled ? (
                <p className="type-secondary text-muted">
                  Here it stopped reporting: no activity was saved for the last{" "}
                  {formatDurationMs(gap, { style: "precise" })}, past the{" "}
                  {formatDurationMs(threshold)} stall limit.
                </p>
              ) : null}
            </div>
          ) : null}
          {recovery ? (
            <div className={cn("space-y-1", cause && "border-t border-border pt-4")}>
              <h3 className="type-secondary font-semibold">{recovery.title}</h3>
              <p className="type-secondary text-muted">{recovery.description}</p>
              {recovery.scheduledAt ? (
                <p className="text-xs text-muted">
                  Scheduled for <TimeDisplay initialNow={now} value={recovery.scheduledAt} />
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        {items.length ? (
          <div className="min-w-0 border-t border-border md:border-t-0 md:border-s">
            <div className="px-4 pt-4 sm:px-5">
              <h3 className="type-secondary font-semibold">What to do next</h3>
              <p className="type-annotation text-muted">
                In order. The session holds the actions; these help you decide.
              </p>
            </div>
            <NextSteps items={items} />
          </div>
        ) : null}
      </div>
    </ContentSection>
  );
}

const recordStates = { unrecorded: "Not recorded", unavailable: "Unavailable" } as const;

function RecordedConfiguration({
  credentialUnavailable,
  executionProfile,
  executionProfileAttempt,
  frozenContext,
  mcp,
  names,
  routingDecision,
  skills,
  workflow,
}: {
  credentialUnavailable: boolean;
  executionProfile?: RunInspectorExecutionProfile;
  executionProfileAttempt?: number;
  frozenContext?: RunInspectorContext;
  mcp?: RunInspectorMcpManifest | "unavailable" | null;
  names?: RunInspectorNames;
  routingDecision?: RunInspectorRoutingDecision;
  skills: RunInspectorSkills;
  workflow: boolean;
}) {
  const profile = executionProfile?.kind === "recorded" ? executionProfile.profile : null;
  const rows: { id: string; label: string; value: ReactNode; recorded: boolean }[] = [];
  if (executionProfile)
    rows.push({
      id: "execution-profile",
      label:
        executionProfileAttempt === undefined
          ? "Execution profile"
          : `Execution profile (job attempt ${executionProfileAttempt})`,
      recorded: Boolean(profile),
      value: profile
        ? [
            `${RUN_PROVIDER_LABELS[profile.provider]} · ${profile.model}`,
            profile.agentId
              ? `${names?.agents[profile.agentId] ?? "Recorded agent"}${
                  names?.promptRevisionNumber
                    ? ` · prompt revision ${names.promptRevisionNumber}`
                    : ""
                }`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : recordStates[executionProfile.kind as keyof typeof recordStates],
    });
  if (routingDecision)
    rows.push({
      id: "routing-decision",
      label: "Routing decision",
      recorded: routingDecision.kind === "recorded",
      value:
        routingDecision.kind === "recorded"
          ? `${routingDecision.receipt.stage ? `Stage ${routingDecision.receipt.stage.slug} · ` : ""}Task class ${routingDecision.receipt.taskClassName ?? "Unmatched"}`
          : recordStates[routingDecision.kind],
    });
  if (frozenContext)
    rows.push({
      id: "frozen-inputs",
      label: "Frozen inputs",
      recorded: frozenContext.kind === "recorded",
      value: frozenContext.kind === "recorded" ? "Recorded" : recordStates[frozenContext.kind],
    });
  rows.push({
    id: "skill-revisions",
    label: "Skill revisions",
    recorded: skills.kind === "recorded" && skills.revisions.length > 0,
    value:
      skills.kind === "recorded"
        ? skills.revisions.length
          ? `${formatCount(skills.revisions.length)} ${plural(skills.revisions.length, "revision")}`
          : "None included"
        : recordStates[skills.kind],
  });
  if (credentialUnavailable)
    rows.push({
      id: "service-credential",
      label: "Service credential",
      recorded: false,
      value: recordStates.unavailable,
    });
  if (mcp === "unavailable")
    rows.push({
      id: "mcp-manifest",
      label: "MCP manifest",
      recorded: false,
      value: recordStates.unavailable,
    });
  else if (mcp && mcp.manifest.servers.length > 0)
    rows.push({
      id: "mcp-manifest",
      label: mcp.kind === "planned" ? "Planned MCP manifest" : "Pinned MCP manifest",
      recorded: true,
      value: `${formatCount(mcp.manifest.servers.length)} ${plural(mcp.manifest.servers.length, "server")}`,
    });
  if (workflow) rows.push({ id: "workflow", label: "Workflow", recorded: true, value: "Recorded" });
  return (
    <ContentSection
      description="What this attempt was pinned to when it started. Names are current; revisions are from this attempt."
      headingId="recorded-configuration-heading"
      id="recorded-configuration"
      title="Recorded configuration"
    >
      <div className="ui-sheet min-w-0 overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="type-annotation border-b border-border text-left font-semibold uppercase tracking-[0.06em] text-muted">
              <th className="px-4 py-2.5 sm:px-5" scope="col">
                Record
              </th>
              <th className="px-4 py-2.5 sm:px-5" scope="col">
                Recorded for this attempt
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                className="scroll-mt-8 border-b border-border last:border-b-0"
                id={row.recorded ? undefined : row.id}
                key={row.id}
              >
                <th className="px-4 py-3 text-left font-semibold sm:px-5" scope="row">
                  {row.recorded ? (
                    <a className="text-foreground hover:text-accent" href={`#${row.id}`}>
                      {row.label}
                    </a>
                  ) : (
                    row.label
                  )}
                </th>
                <td
                  className={cn(
                    "px-4 py-3 [overflow-wrap:anywhere] sm:px-5",
                    !row.recorded && "text-muted",
                  )}
                >
                  {row.value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ContentSection>
  );
}

function RunCredentialFields({
  credential,
  initialNow,
  principalName,
}: {
  credential: RunInspectorCredential;
  initialNow: string;
  principalName?: string;
}) {
  return (
    <>
      <MetadataItem
        label="Service credential binding"
        value={`Recorded service binding · Version ${credential.bindingVersion}`}
      />
      <MetadataItem
        label="Credential owner"
        value={principalName ?? "Service principal details unavailable"}
      />
      <MetadataItem label="Secret revision" value={credential.materialRevision} />
      <MetadataItem
        label="Credential resolved"
        value={<TimeDisplay initialNow={initialNow} value={credential.resolvedAt} />}
      />
    </>
  );
}

const skillSourceLabels = {
  wallie_builtin: "Wallie built-in",
  manual: "Factory-authored",
  repository: "Repository",
};

function RunSkillRevisions({
  revisions,
}: {
  revisions: Extract<RunInspectorSkills, { kind: "recorded" }>["revisions"];
}) {
  return (
    <PageSection
      anchorId="skill-revisions"
      title="Skill revisions"
      tagline="Revisions included in this attempt’s prompt."
    >
      <ul className="ui-sheet divide-y divide-border">
        {revisions.map((revision) => (
          <li key={revision.revisionId} className="min-w-0 space-y-3 px-4 py-5 sm:px-5">
            <div className="space-y-1">
              <h3 className="break-words text-sm font-semibold text-foreground">{revision.name}</h3>
              <p className="type-annotation text-muted">
                Revision {revision.version} · {skillSourceLabels[revision.sourceKind]}
              </p>
            </div>
            <MetadataList>
              <MetadataItem label="Revision ID" copyValue={revision.revisionId} />
              <MetadataItem label="Content SHA-256" copyValue={revision.contentSha256} />
            </MetadataList>
          </li>
        ))}
      </ul>
    </PageSection>
  );
}

function recoveryNotice(
  run: WorkspaceRunCatalogItem,
  archivedFactory: boolean,
  newerRunHref?: string,
): {
  title: string;
  description: string;
  scheduledAt?: string | null;
  sessionAction?: boolean;
} | null {
  const recovery = run.recovery;
  if (recovery?.sourceRecoveryRequired)
    return {
      title: "Source recovery needed",
      sessionAction: true,
      description: archivedFactory
        ? "Runs can’t be retried while this factory is archived."
        : "Check recovery options in the session before retrying.",
    };
  const publication = recovery?.publication;
  if (publication?.status === "pending" || publication?.status === "claimed")
    return {
      title: publication.deadlineExpired
        ? "Publication recovery expired"
        : "Publishing saved output",
      sessionAction: publication.deadlineExpired,
      description: publication.deadlineExpired
        ? "The saved output could not be accepted before its recovery deadline." +
          (archivedFactory ? "" : " Review the session before retrying.")
        : "Wallie is trying to publish this attempt’s saved output. It isn’t available for review yet.",
    };
  if (recovery?.queue.state === "retry_scheduled")
    return {
      title: "Retry scheduled",
      description: "A retry is queued. This failed attempt keeps its own outcome and transcript.",
      scheduledAt: recovery.queue.scheduledAt,
    };
  if (newerRunHref || recovery?.queue.state === "superseded")
    return {
      title: "A newer attempt exists",
      description: "The activity and outcome here still belong to the selected attempt.",
    };
  // The deadline is read on its own, so other missing details do not hide it.
  if (
    (run.status === "running" || run.status === "started") &&
    recovery?.worker.state === "deadline_expired"
  )
    return {
      title: "Worker deadline exceeded",
      sessionAction: true,
      description:
        "The recorded worker deadline has passed." +
        (archivedFactory ? "" : " Check the session before retrying."),
    };
  if (!recovery?.metadataAvailable)
    return {
      title: "Recovery details unavailable",
      sessionAction: true,
      description: archivedFactory
        ? "Recovery details for this attempt could not be loaded."
        : "Current recovery details could not be loaded. Open the session to check its available actions.",
    };
  if (run.status === "running" || run.status === "started") {
    if (recovery.activity.state === "stale")
      return {
        title: "No recent activity",
        sessionAction: true,
        description:
          "No activity has been saved recently. This alone does not confirm that the worker stopped." +
          (archivedFactory ? "" : " Check the session before taking action."),
      };
  }
  if (!archivedFactory && (run.status === "error" || run.status === "canceled"))
    return {
      title: "Review before retrying",
      sessionAction: true,
      description:
        run.failure?.recovery ??
        "Review this attempt in the session and use its available recovery actions to continue.",
    };
  return null;
}
