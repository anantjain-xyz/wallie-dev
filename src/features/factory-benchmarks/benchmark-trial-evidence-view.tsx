import { createHash } from "node:crypto";
import Link from "next/link";
import type { ReactNode } from "react";

import { formatCount, formatDurationMs, plural } from "@/components/insights/format";
import { FactList } from "@/components/insights/lists";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Verdict, type VerdictTone } from "@/components/insights/verdict";
import { BackLink } from "@/components/ui/back-link";
import { ContentSection } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status, agentRunStatusValue } from "@/components/ui/status";
import { ScoreOutcome, scoreReason, scoreValue } from "@/features/factory-scorers/score-outcome";
import { ReviewUnifiedDiff } from "@/features/sessions/detail/review-unified-diff";
import { BrowserScreenshotInspector } from "@/features/wallie/browser-screenshot-evidence";
import { BrowserVideoInspector } from "@/features/wallie/browser-video-evidence";
import type { RunTranscriptPage } from "@/features/wallie/run-transcript-contracts";
import { RunTranscriptLive } from "@/features/wallie/run-transcript-live";
import type { BenchmarkTrialEvidence as Detail } from "@/lib/factory-benchmarks/trial-evidence-contracts";
import { workspaceRunDetailPath } from "@/lib/routes";

import { BenchmarkTrialCitation } from "./benchmark-trial-citation";
import {
  benchmarkCandidateRole,
  benchmarkHarnessNames,
  benchmarkReasonLabel,
  benchmarkRuntimeNames,
  benchmarkTrialDisplayState,
} from "./benchmark-trial-labels";
import { BenchmarkTrialRefresh } from "./benchmark-trial-refresh";
import { BenchmarkTrialTranscriptRetry } from "./benchmark-trial-transcript-retry";

type Availability = Detail["source"]["availability"];
type Score = Detail["scores"][number];

const link = "underline underline-offset-4 hover:text-accent";

function EvidenceState({ availability, missing }: { availability: Availability; missing: string }) {
  return (
    <p className="type-secondary text-muted">
      {availability === "withheld" ? "Workspace evidence policy withholds this content." : missing}
    </p>
  );
}

function hasBrowserMedia(evidence: Detail["source"] | Detail["output"]) {
  const { owner, mediaPlanMatched } = evidence;
  return Boolean(owner && mediaPlanMatched && owner.commitSha && owner.treeSha);
}

function ExactBrowserMedia({
  evidence,
  side,
  endpoint,
}: {
  evidence: Detail["source"] | Detail["output"];
  side: "original" | "output";
  endpoint: string;
}) {
  const { owner } = evidence;
  if (!owner || !hasBrowserMedia(evidence) || !owner.commitSha || !owner.treeSha) {
    return (
      <EvidenceState
        availability={evidence.availability}
        missing={
          side === "original"
            ? owner
              ? "No browser evidence matches the original run’s accepted commit and tree."
              : "No matching original run is available."
            : "No browser evidence for the accepted output commit and tree."
        }
      />
    );
  }

  const trial = {
    endpoint: `${endpoint}/media/${side}`,
    side,
    runId: owner.runId,
    attemptCount: owner.attemptCount,
    commitSha: owner.commitSha,
    treeSha: owner.treeSha,
  };
  return (
    <div className="min-w-0 space-y-2">
      <BrowserScreenshotInspector trial={trial} />
      <BrowserVideoInspector trial={trial} />
    </div>
  );
}

/** Files and lines changed, counted from the unified patch already in the payload. */
export function patchSize(patch: string) {
  let files = 0;
  let headers = 0;
  let added = 0;
  let removed = 0;
  // Lines left in the current hunk, from its "@@ -a,b +c,d @@" header, so
  // content that starts with "+++" or "---" is not mistaken for a file header.
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("+")) {
        added += 1;
        newLeft -= 1;
      } else if (line.startsWith("-")) {
        removed += 1;
        oldLeft -= 1;
      } else if (!line.startsWith("\\")) {
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
    } else if (line.startsWith("diff --git ")) files += 1;
    else if (line.startsWith("+++ ")) headers += 1;
  }
  return { added, files: files || headers, removed };
}

function scorerName(score: Score) {
  return `${score.name} · Revision ${score.revisionNumber}`;
}

/**
 * The scorer the verdict speaks for: the one the comparison was read with, or
 * the only one. With several and none chosen, the verdict speaks for the run.
 */
export function verdictScore(scores: readonly Score[], scorerRevisionId?: string) {
  if (scorerRevisionId) {
    const chosen = scores.find((score) => score.scorerRevisionId === scorerRevisionId);
    if (chosen) return chosen;
  }
  return scores.length === 1 ? scores[0] : undefined;
}

export function trialVerdict(
  detail: Pick<Detail, "output" | "scores" | "trial">,
  scorerRevisionId?: string,
): { tone: VerdictTone; headline: string; detail: string | null } {
  const { trial, output } = detail;
  const score = verdictScore(detail.scores, scorerRevisionId);
  const attempt = output.owner ? `Attempt ${output.owner.attemptCount}` : null;
  const value = score?.score ? scoreValue(score.score) : null;
  const reason =
    trial.eligibilityReason ?? (trial.reason ? benchmarkReasonLabel(trial.reason) : null);
  switch (trial.status) {
    case "excluded":
      return {
        tone: "neutral",
        headline: "Excluded: this trial was left out of the comparison.",
        detail: reason,
      };
    case "pending":
      return benchmarkTrialDisplayState(trial).notScheduled
        ? {
            tone: "neutral",
            headline: "Not scheduled: this trial has not run.",
            detail: "It runs once the comparison’s trials are started.",
          }
        : {
            tone: "neutral",
            headline: "Waiting to run: no output yet.",
            detail: "It is scored after the run finishes.",
          };
    case "running":
      return {
        tone: "neutral",
        headline: "Running: no output yet.",
        detail: "It is scored after the run finishes.",
      };
    case "failed":
    case "timed_out":
      return {
        tone: "bad",
        headline: `Not passed: the run ${trial.status === "failed" ? "failed" : "timed out"}, so it counts as not passed.`,
        detail: reason ? `${reason}. It was not scored.` : "It was not scored.",
      };
    case "canceled":
      return {
        tone: "warn",
        headline: "Canceled: the run was canceled before it finished.",
        detail: "It was not scored.",
      };
    case "unavailable":
      return {
        tone: "warn",
        headline: "Unavailable: the run’s result could not be read.",
        detail: reason,
      };
  }
  if (!score) {
    const total = detail.scores.length;
    const scored = detail.scores.filter(({ status }) => status === "pass" || status === "fail");
    return {
      tone: "neutral",
      headline: !total
        ? "The run completed. No scorer result is available."
        : scored.length === total
          ? `The run completed and ${formatCount(total)} scorers scored it.`
          : `The run completed. ${scored.length ? formatCount(scored.length) : "None"} of the ${formatCount(total)} scorers ${scored.length > 1 ? "have" : "has"} a result.`,
      detail: detail.scores.length
        ? "Choose a scorer on the comparison to see which one decides. Each verdict is under How it was scored."
        : attempt,
    };
  }
  const by = scorerName(score);
  switch (score.status) {
    case "pass":
      return {
        tone: "good",
        headline: `Passed: ${by} ${value ? `scored the output ${value} and passed it` : "passed the output"}.`,
        detail: attempt ? `The run completed on ${attempt.toLowerCase()}.` : null,
      };
    case "fail":
      return {
        tone: "bad",
        headline: `Not passed: the run completed, but ${by} ${value ? `scored the output ${value} and failed it` : "failed the output"}.`,
        detail: score.explanation ? "The scorer’s reasons are under How it was scored." : null,
      };
    case "pending":
      return {
        tone: "neutral",
        headline: `Scoring: the run completed and ${by} has not finished.`,
        detail: null,
      };
    default:
      return {
        tone: "warn",
        headline: `Not scored: the run completed, but ${by} returned ${(
          scoreReason(score.reason) ?? benchmarkReasonLabel(score.status)
        ).toLowerCase()}.`,
        detail: null,
      };
  }
}

function ScoreItem({
  endpoint,
  resultDigest,
  score,
}: {
  endpoint: string;
  resultDigest: string | null;
  score: Score;
}) {
  const reason =
    scoreReason(score.reason) ?? (score.reason ? benchmarkReasonLabel(score.reason) : null);
  return (
    <li className="space-y-2 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="type-label [overflow-wrap:anywhere]">{scorerName(score)}</h3>
        <span className="flex flex-wrap items-center gap-2">
          {score.score ? (
            <span className="type-secondary">
              Score <strong className="tabular-nums">{scoreValue(score.score)}</strong>
            </span>
          ) : null}
          {score.status === "unavailable" ? (
            <Status compact label="Unavailable" value="blocked" />
          ) : (
            <ScoreOutcome
              reason={score.reason}
              status={score.status === "pending" ? "unsettled" : score.status}
            />
          )}
        </span>
      </div>
      {score.explanation ? (
        <p className="type-body whitespace-pre-wrap [overflow-wrap:anywhere]">
          {score.explanation}
        </p>
      ) : null}
      {reason ? <p className="type-secondary text-muted">{reason}</p> : null}
      {score.evidenceAvailability === "withheld" ? (
        <p className="type-secondary text-muted">Supporting evidence was withheld.</p>
      ) : null}
      {score.evidenceAvailability === "available" &&
      resultDigest &&
      score.evidenceLocations.length ? (
        <>
          <h4 className="type-label font-semibold text-muted">Cited passages</h4>
          <ul className="space-y-2">
            {score.evidenceLocations.map(({ kind, location }, index) => {
              const query = new URLSearchParams({
                resultDigest,
                scorerRevisionId: score.scorerRevisionId,
                index: String(index),
              });
              const sourceLabel =
                kind === "artifact" ? "Replay artifact" : "Replay validation report";
              const label =
                location.kind === "lines"
                  ? `${sourceLabel} · Lines ${location.startLine}–${location.endLine}`
                  : sourceLabel;
              const href = `${endpoint}/citation?${query}`;
              return (
                <li key={href + label}>
                  <BenchmarkTrialCitation label={label} href={href} />
                </li>
              );
            })}
          </ul>
        </>
      ) : score.evidenceAvailability === "available" ||
        (score.evidenceAvailability === "unavailable" && (score.score || score.explanation)) ? (
        <p className="type-secondary text-muted">Cited source isn’t viewable here.</p>
      ) : null}
    </li>
  );
}

function Commit({ sha }: { sha: string | null }) {
  return sha ? <span className="font-mono [overflow-wrap:anywhere]">{sha}</span> : <>unavailable</>;
}

export function BenchmarkTrialEvidenceView({
  detail,
  transcript,
  endpoint,
  comparisonHref,
  scorerRevisionId,
  workspaceSlug,
}: {
  detail: Detail;
  transcript: RunTranscriptPage | "retry" | null;
  endpoint: string;
  comparisonHref: string;
  /** The scorer the comparison was read with, so the verdict matches it. */
  scorerRevisionId?: string;
  workspaceSlug: string;
}) {
  const { source, output, task, trial, candidate, frozenInputs, diff, suite } = detail;
  const harness = benchmarkHarnessNames[candidate.harness] ?? candidate.harness;
  const role = benchmarkCandidateRole(candidate.position);
  const runtime = benchmarkRuntimeNames[candidate.workerRuntime] ?? candidate.workerRuntime;
  const active = trial.status === "pending" || trial.status === "running";
  const { label, notScheduled } = benchmarkTrialDisplayState(trial);
  const { resultDigest } = output;
  const outputAccepted = output.availability === "available" && resultDigest !== null;
  const outputMissing = notScheduled
    ? "Not scheduled. No accepted output."
    : active
      ? "No accepted output yet."
      : trial.status === "succeeded" && source.availability === "unavailable"
        ? "Accepted output is unavailable because the original evidence could not be read."
        : "No accepted output.";
  const transcriptEndpoint = `${endpoint}/transcript`;
  const verdict = trialVerdict(detail, scorerRevisionId);
  const chosen = verdictScore(detail.scores, scorerRevisionId);
  const scores = chosen
    ? [chosen, ...detail.scores.filter((score) => score !== chosen)]
    : detail.scores;
  const diffShown = diff.availability === "available" && diff.patch !== null;
  const size = diffShown && diff.patch ? patchSize(diff.patch) : null;
  const anyMedia = hasBrowserMedia(output) || hasBrowserMedia(source);
  const runLink = (owner: NonNullable<Detail["source"]["owner"]>, children: ReactNode) => (
    <Link
      className={link}
      href={workspaceRunDetailPath(workspaceSlug, owner.runId, { attempt: owner.attemptCount })}
      prefetch={false}
    >
      {children}
    </Link>
  );

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        title={task.name}
        className="mb-6 sm:mb-6"
        description={
          <span className="[overflow-wrap:anywhere]">
            What {candidate.model} did with this task on repeat {trial.repetition}, and how it was
            scored. {suite.name} · Revision {suite.revisionNumber}.
          </span>
        }
        eyebrow={
          <BackLink className="hover:text-foreground" href={comparisonHref} prefetch={false}>
            Comparison
          </BackLink>
        }
        eyebrowAsPlain
        actionsRightOnDesktop
        // Always present: it keeps focus when a refresh moves the trial on.
        actions={<BenchmarkTrialRefresh />}
      />
      <div className="space-y-10">
        <Verdict detail={verdict.detail} headline={verdict.headline} tone={verdict.tone} />

        <ContentSection
          description="What every configuration was asked to do, frozen from the original session."
          headingId="trial-task-heading"
          id="trial-task"
          number={1}
          title="The task"
        >
          <div className="ui-sheet grid min-w-0 divide-y divide-border lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
            <div className="min-w-0 space-y-2 p-4 sm:p-5">
              <h3 className="type-label">Acceptance criteria</h3>
              <p className="type-body whitespace-pre-wrap [overflow-wrap:anywhere]">
                {task.acceptanceCriteria ??
                  (source.availability === "withheld"
                    ? "Workspace evidence policy withholds the acceptance criteria."
                    : source.availability === "available"
                      ? "No acceptance criteria were retained for this task revision."
                      : "Acceptance criteria are unavailable for the exact original run.")}
              </p>
              {task.acceptanceTruncated ? (
                <p className="type-secondary text-muted">
                  The retained criteria exceed this preview.
                </p>
              ) : null}
            </div>
            <div className="min-w-0 p-4 sm:p-5">
              <FactList
                items={[
                  {
                    label: "Original run",
                    value: source.owner ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <Status compact value={agentRunStatusValue(source.owner.runStatus)} />
                        {runLink(source.owner, `Attempt ${source.owner.attemptCount}`)}
                      </span>
                    ) : (
                      "No matching original run"
                    ),
                  },
                  { label: "Task revision", value: `Revision ${task.revisionNumber}` },
                  ...(task.tags.length
                    ? [
                        {
                          label: "Tags",
                          value: (
                            <span className="flex flex-wrap gap-1">
                              {task.tags.map((tag) => (
                                <span
                                  className="type-annotation rounded-content border border-border px-1.5"
                                  key={tag}
                                >
                                  {tag}
                                </span>
                              ))}
                            </span>
                          ),
                        },
                      ]
                    : []),
                  { label: "Starting commit", value: <Commit sha={frozenInputs.checkoutSha} /> },
                  { label: "Trial timeout", value: formatDurationMs(trial.timeoutMs) },
                  { label: "Seed", value: <span className="font-mono">{trial.seed}</span> },
                  ...(trial.eligibilityReason
                    ? [{ label: "Eligibility", value: trial.eligibilityReason }]
                    : []),
                ]}
              />
            </div>
          </div>
        </ContentSection>

        <ContentSection
          description={`${[role, harness, runtime].filter(Boolean).join(" · ")}, replaying the task from the starting commit.`}
          headingId="trial-output-heading"
          id="trial-output"
          number={2}
          title={`What ${candidate.model} did`}
        >
          <div className="ui-sheet min-w-0">
            <StatTiles label="This trial’s run">
              <StatTile
                label="Run"
                note={
                  output.owner
                    ? [
                        `Attempt ${output.owner.attemptCount}`,
                        output.validation
                          ? `validation ${benchmarkReasonLabel(output.validation.status).toLowerCase()}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined
                }
                value={label}
              />
              {size ? (
                <StatTile
                  label="Change"
                  note={`${plural(size.added, "line")} added · ${formatCount(size.removed)} removed`}
                  unit={size.files === 1 ? "file" : "files"}
                  value={formatCount(size.files)}
                />
              ) : null}
            </StatTiles>
            {outputAccepted ? null : (
              <div className="border-t border-border px-4 py-3 sm:px-5">
                <EvidenceState availability={output.availability} missing={outputMissing} />
              </div>
            )}
            <section
              aria-labelledby="trial-diff-heading"
              className="min-w-0 space-y-3 border-t border-border p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="type-label" id="trial-diff-heading">
                  Output diff
                </h3>
                {diffShown ? (
                  <span className="type-secondary text-muted">
                    From starting commit <Commit sha={output.inputCommitSha} /> to accepted output{" "}
                    <Commit sha={output.owner?.commitSha ?? null} />
                  </span>
                ) : null}
              </div>
              {diffShown ? (
                diff.patch ? (
                  <ReviewUnifiedDiff
                    label="Unified diff for this trial output"
                    patch={diff.patch}
                  />
                ) : (
                  <p className="type-secondary text-muted">
                    No code changes between these commits.
                  </p>
                )
              ) : (
                <EvidenceState
                  availability={diff.availability}
                  missing={
                    notScheduled
                      ? "Not scheduled. No output diff."
                      : active
                        ? "No output diff yet."
                        : "An exact output diff was not retained for this trial."
                  }
                />
              )}
            </section>
            {anyMedia ? (
              <div className="grid min-w-0 divide-y divide-border border-t border-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                <section
                  aria-labelledby="trial-output-media"
                  className="min-w-0 space-y-3 p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="type-label" id="trial-output-media">
                      Browser evidence: this output
                    </h3>
                    {output.owner ? (
                      <Status compact value={agentRunStatusValue(output.owner.runStatus)} />
                    ) : null}
                  </div>
                  {outputAccepted ? (
                    <ExactBrowserMedia evidence={output} side="output" endpoint={endpoint} />
                  ) : (
                    <EvidenceState availability={output.availability} missing={outputMissing} />
                  )}
                </section>
                <section
                  aria-labelledby="trial-original-media"
                  className="min-w-0 space-y-3 p-4 sm:p-5"
                >
                  <h3 className="type-label" id="trial-original-media">
                    Browser evidence: original run
                  </h3>
                  <ExactBrowserMedia evidence={source} side="original" endpoint={endpoint} />
                </section>
              </div>
            ) : (
              <div className="type-secondary flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-muted sm:px-5">
                <span>
                  {output.availability === "withheld"
                    ? "Workspace evidence policy withholds this output’s browser evidence."
                    : "No browser evidence for this output."}{" "}
                  {source.availability === "withheld"
                    ? "Workspace evidence policy withholds the original run’s browser evidence."
                    : source.owner
                      ? "No browser evidence matches the original run’s accepted commit and tree."
                      : "No matching original run is available."}
                </span>
                {output.owner ? runLink(output.owner, "Open the replay run") : null}
              </div>
            )}
          </div>
        </ContentSection>

        <ContentSection
          description="The scorer’s verdict, its reasons, and the passages it cited."
          headingId="trial-scores-heading"
          id="trial-scores"
          number={3}
          title="How it was scored"
        >
          <div className="ui-sheet min-w-0">
            {scores.length ? (
              <ul className="divide-y divide-border">
                {scores.map((score) => (
                  <ScoreItem
                    endpoint={endpoint}
                    key={score.scorerRevisionId}
                    resultDigest={resultDigest}
                    score={score}
                  />
                ))}
              </ul>
            ) : (
              <p className="type-secondary p-4 text-muted sm:p-5">
                {active || notScheduled
                  ? "Scored after the run finishes."
                  : "No scorer results are available for this trial."}
              </p>
            )}
          </div>
        </ContentSection>

        {transcript === "retry" && output.owner ? (
          <BenchmarkTrialTranscriptRetry
            key={`${output.owner.runId}:${output.owner.attemptCount}`}
            workspaceId={detail.workspaceId}
            runId={output.owner.runId}
            attemptCount={output.owner.attemptCount}
            endpoint={transcriptEndpoint}
          />
        ) : transcript && transcript !== "retry" ? (
          <RunTranscriptLive
            key={createHash("sha256").update(JSON.stringify(transcript)).digest("hex")}
            workspaceId={detail.workspaceId}
            runId={transcript.runId}
            initialPage={transcript}
            trialEndpoint={transcriptEndpoint}
          />
        ) : (
          <ContentSection
            headingId="trial-transcript-heading"
            id="trial-transcript"
            title="Transcript"
          >
            <div className="ui-sheet p-4 sm:p-5">
              <EvidenceState
                availability={output.availability}
                missing={
                  output.transcriptExpiredAt
                    ? "This transcript expired under the workspace retention policy."
                    : notScheduled
                      ? "Not scheduled. No transcript."
                      : active
                        ? "No transcript yet."
                        : "No retained transcript is available for this trial."
                }
              />
            </div>
          </ContentSection>
        )}
      </div>
    </PageContainer>
  );
}
