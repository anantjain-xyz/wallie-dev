"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { GlassFill } from "@/components/ui/glass";
import { ArtifactPanel, artifactBodyCacheKey } from "@/features/sessions/detail/artifact-panel";
import { sessionReviewReadOnlyReason } from "@/features/sessions/review/comment-access";
import { SessionCompletionSummary } from "@/features/sessions/detail/session-completion-summary";
import { SessionReviewBar } from "@/features/sessions/detail/session-review-bar";
import { SessionStageWorkspace } from "@/features/sessions/detail/session-stage-workspace";
import { resolveReviewMode } from "@/features/sessions/detail/review-mode";
import { StageTimeline, type StageTimelineEntry } from "@/features/sessions/detail/stage-timeline";
import {
  SessionExecutionProvider,
  usePublishExecution,
} from "@/features/sessions/detail/execution-summary";
import { SessionExecutionSummary } from "@/features/sessions/detail/session-execution-summary";
import type { SessionPhaseStatus } from "@/features/sessions/types";

const stages = [
  { description: "Plan", id: "plan", name: "Plan", position: 0, slug: "plan" },
  { description: "Build", id: "build", name: "Build", position: 1, slug: "build" },
];

type ReviewFixtureArtifact = { source: string; html: string; version: number };

/** Exercise real UI components without launching runs or changing workspace data. */
export function InteractionMotionPreview({
  initialNow,
  reviewArtifact,
}: {
  initialNow: string;
  reviewArtifact: ReviewFixtureArtifact;
}) {
  return (
    <SessionExecutionProvider>
      <InteractionMotionContent initialNow={initialNow} reviewArtifact={reviewArtifact} />
    </SessionExecutionProvider>
  );
}

function InteractionMotionContent({
  initialNow,
  reviewArtifact,
}: {
  initialNow: string;
  reviewArtifact: ReviewFixtureArtifact;
}) {
  const searchParams = useSearchParams();
  const referenceMode = searchParams.get("reference") === "1";
  const reviewState = searchParams.get("reviewState");
  const reviewFixture = ["editable", "approved", "completed", "archived"].includes(
    reviewState ?? "",
  );
  const artifactId = reviewFixture ? "11111111-1111-4111-8111-111111111111" : undefined;
  // "completed" is a session that final approval also archived; "archived" was put away unfinished.
  const archivedAt =
    reviewState === "completed" || reviewState === "archived" ? "2026-11-08T12:00:00Z" : null;
  usePublishExecution({
    sessionId: "preview",
    run: undefined,
    connection: "live",
    nowMs: Date.parse(initialNow),
    stallTimeoutMs: 60000,
  });
  const [phaseStatus, setPhaseStatus] = useState<SessionPhaseStatus>(
    reviewState === "approved" || reviewState === "completed"
      ? "approved"
      : reviewFixture
        ? "awaiting_review"
        : "in_progress",
  );
  const [version, setVersion] = useState(reviewArtifact.version);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState("build");
  const source =
    version === reviewArtifact.version
      ? reviewArtifact.source
      : `# Implementation complete\n\nVersion ${version} is ready for review.`;
  const paragraphStart = source.indexOf("Version");
  const showingBuild = selected === "build";
  const artifact = (
    <ArtifactPanel
      emptyText="No artifact yet."
      initialFormattedArtifact={
        version === reviewArtifact.version ? (
          <div dangerouslySetInnerHTML={{ __html: reviewArtifact.html }} />
        ) : (
          <div>
            <h2 data-ts={2} data-te={25}>
              Implementation complete
            </h2>
            <p data-ts={paragraphStart} data-te={source.length}>
              Version {version} is ready for review.
            </p>
          </div>
        )
      }
      initialFormattedArtifactKey={artifactBodyCacheKey("preview", "build", version, artifactId)}
      initialNow={initialNow}
      isDrafting={false}
      isAwaitingReview={phaseStatus === "awaiting_review"}
      latestArtifact={{
        id: artifactId,
        createdAt: initialNow,
        payload: source,
        stageSlug: "build",
        version,
      }}
      loadLatest
      readOnlyReason={sessionReviewReadOnlyReason({ archivedAt, phaseStatus })}
      sessionId="preview"
      stageSlug="build"
    />
  );
  const timeline: StageTimelineEntry[] = stages.map((stage) => ({
    stage,
    phaseStatus: stage.slug === "build" && phaseStatus !== "approved" ? phaseStatus : null,
    status: stage.slug === "plan" || phaseStatus === "approved" ? "completed" : "current",
  }));
  return (
    <main
      id="main-content"
      aria-labelledby="review-preview-heading"
      className="mx-auto max-w-4xl space-y-6 p-5 sm:p-10"
    >
      <h1 id="review-preview-heading" className="text-2xl font-semibold">
        {referenceMode ? "Review Workbench" : "Session interaction preview"}
      </h1>
      {reviewFixture && !referenceMode ? (
        <p className="text-sm text-muted">
          Session fixture: {phaseStatus === "approved" ? "Approved" : "Not approved"} ·{" "}
          {archivedAt ? "Archived" : "Unarchived"}
        </p>
      ) : null}
      {!referenceMode ? (
        <>
          <div className="flex flex-wrap gap-2">
            <Button className="ui-button" onClick={() => setPhaseStatus("in_progress")}>
              Running
            </Button>
            <Button className="ui-button" onClick={() => setPhaseStatus("awaiting_review")}>
              Ready for review
            </Button>
            <Button className="ui-button" onClick={() => setPhaseStatus("approved")}>
              Complete session
            </Button>
            <Button className="ui-button" onClick={() => setVersion((value) => value + 1)}>
              New artifact version
            </Button>
            <Button className="ui-button" onClick={() => setRefresh((value) => value + 1)}>
              Refresh snapshot
            </Button>
            <Dialog>
              <DialogTrigger className="ui-button">
                <GlassFill />
                Open dialog
              </DialogTrigger>
              <DialogContent title="Interaction preview">
                <p>Press Escape to return to the trigger.</p>
              </DialogContent>
            </Dialog>
          </div>
          <p className="text-xs text-muted">Snapshot refreshes: {refresh}</p>
        </>
      ) : null}
      <StageTimeline timeline={timeline} selectedStageSlug={selected} onSelect={setSelected} />
      <SessionExecutionSummary
        sessionId="preview"
        stageId="build"
        stageName="Build"
        phaseStatus={phaseStatus}
        archivedAt={archivedAt}
        initialNow={initialNow}
      />
      <SessionCompletionSummary session={{ phaseStatus, pullRequests: [] }} />
      {referenceMode ? (
        <SessionStageWorkspace
          stageName={showingBuild ? "Build" : "Plan"}
          stageSlug={selected}
          focus={showingBuild ? "artifact" : "empty"}
          emptyText="No output was recorded for this stage."
          artifact={showingBuild ? artifact : null}
          activity={null}
          reviewControls={
            showingBuild ? (
              <SessionReviewBar
                approveLabel="Approve stage"
                approveDescription="Approval advances or completes the session. Final-stage approval may also archive the session."
                mode={resolveReviewMode({
                  archivedAt,
                  canApprove: true,
                  phaseStatus,
                  selectedStageIsCurrent: showingBuild,
                })}
                onApprove={() => setPhaseStatus("approved")}
                onReject={() => {
                  setPhaseStatus("rejected");
                  return Promise.resolve("accepted");
                }}
                reviewArtifact={artifactId ? { artifactId, stageId: "build", version } : null}
                phaseActionPending={null}
                stageName="Build"
              />
            ) : null
          }
        />
      ) : (
        artifact
      )}
    </main>
  );
}
