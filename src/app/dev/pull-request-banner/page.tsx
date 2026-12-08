import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { isProductionDeploy } from "@/env/deploy";
import { SessionDetailPageClient } from "@/features/sessions/detail/session-detail-page-client";

const now = "2026-11-08T12:00:00.000Z";
const sessionId = "pull-request-banner-preview";
const stageId = "build";
const artifactId = "11111111-1111-4111-8111-111111111111";
const fullName = "anantjain-xyz/wallie-dev";
const htmlUrl = `https://github.com/${fullName}`;
const artifact =
  "The upload endpoint, image processing, and workspace logo display are implemented.";

/** Isolated detail-page fixture; browser tests supply review evidence without workspace writes. */
export default async function PullRequestBannerPreview({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const { state } = await searchParams;
  const inFlight = state === "in-flight";
  const numbers = state === "unlinked" ? [] : inFlight ? [592, 593, 594] : [592];
  return (
    <AppShell
      workspace={{ id: "preview", name: "Wallie", slug: "preview" }}
      onboarding={null}
      pathnameOverride="/w/preview/sessions/1"
      viewerId="preview"
      viewerEmail="preview@example.com"
      viewerAvatarUrl={null}
      workspaceAvatarUrl={null}
    >
      <SessionDetailPageClient
        activity={null}
        initialNow={now}
        repository={{ defaultBranch: "main", fullName, htmlUrl }}
        initialData={{
          creatorDisplayName: null,
          workspaceSlug: "preview",
          session: {
            id: sessionId,
            number: 1,
            title: "Workspace branding and logo upload",
            promptMd: "Allow workspaces to customize their logo.",
            archivedAt: null,
            attachments: [],
            artifacts: [
              { id: artifactId, createdAt: now, stageSlug: stageId, version: 1, payload: artifact },
            ],
            phaseCompletions: [],
            pullRequests: numbers.map((number) => ({
              id: String(number),
              pullRequestNumber: number,
              pullRequestUrl: `${htmlUrl}/pull/${number}`,
            })),
            currentStageId: stageId,
            currentStageSlug: stageId,
            currentArtifactId: artifactId,
            currentArtifactVersion: 1,
            phaseStatus: inFlight ? "in_progress" : "awaiting_review",
            createdAt: now,
            updatedAt: now,
            linearIssueId: null,
            linearIssueUrl: null,
            pipeline: {
              stages: [{ id: stageId, slug: stageId, name: "Build", description: "", position: 0 }],
            },
          },
        }}
        latestRun={
          inFlight
            ? { id: "preview-run", stageId, status: "success", createdAt: now, updatedAt: now }
            : null
        }
        initialFormattedArtifact={<p>{artifact}</p>}
        initialFormattedArtifactKey={`${sessionId}:${stageId}:id:${artifactId}`}
      />
    </AppShell>
  );
}
