import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionDetailPageClient } from "@/features/sessions/detail/session-detail-page-client";
import type { SessionReviewSession } from "@/features/sessions/detail/data";

type PageProps = ComponentProps<typeof SessionDetailPageClient>;

export const sessionId = "11111111-1111-4111-8111-111111111111";
export const artifactId = "22222222-2222-4222-8222-222222222222";
export const minute = (value: number) => new Date(Date.UTC(2026, 5, 7, 10, value)).toISOString();
export const stages = ["Plan", "Build", "Ship"].map((name, position) => ({
  description: "",
  id: `stage-${position}`,
  name,
  position,
  slug: name.toLowerCase(),
}));

/** A session on its first stage, whose only artifact waits for review. */
export const reviewableSession: SessionReviewSession = {
  archivedAt: null,
  artifacts: [
    {
      createdAt: minute(0),
      id: artifactId,
      payload: "Artifact text",
      stageSlug: stages[0]!.slug,
      version: 1,
    },
  ],
  attachments: [],
  createdAt: minute(0),
  currentArtifactId: artifactId,
  currentArtifactVersion: 1,
  currentStageId: stages[0]!.id,
  currentStageSlug: stages[0]!.slug,
  id: sessionId,
  linearIssueId: null,
  linearIssueUrl: null,
  number: 7,
  phaseCompletions: [],
  phaseStatus: "awaiting_review",
  pipeline: { stages },
  promptMd: "Build it",
  pullRequests: [],
  rejectionCount: 0,
  title: "Session",
  updatedAt: minute(0),
};

export function sessionPage(session: SessionReviewSession, props: Partial<PageProps> = {}) {
  return (
    <OverlayProvider>
      <SessionDetailPageClient
        activity={null}
        canReview
        initialData={{ creatorDisplayName: null, session, workspaceSlug: "acme" }}
        initialFormattedArtifact={<p>Formatted artifact</p>}
        initialFormattedArtifactKey={`${sessionId}:${session.currentStageSlug}:id:${artifactId}`}
        {...props}
      />
    </OverlayProvider>
  );
}

/** Lets every answered request, lazy import and effect land. Uses no timers. */
export async function settle(rounds = 1) {
  for (let round = 0; round < rounds; round += 1)
    await act(async () => void (await new Promise(setImmediate)));
}

export type SentRequest = { body: Record<string, unknown>; method: string; path: string };

/** Answers the page's reads and records its writes, each of which `answer` replies to. */
export function serve(answer: (request: SentRequest) => Promise<Response> | Response) {
  const sent: SentRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const request = {
        body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
        method,
        path,
      };
      sent.push(request);
      return answer(request);
    }
    if (path.endsWith("/approval-review"))
      return Response.json({ blockingCount: 0, reviewRevision: 3 });
    if (path.endsWith("/reviews"))
      return Response.json({
        counts: { blocking: 0, open: 0, total: 0 },
        nextCursor: null,
        reviewRevision: 3,
        submittedThreadRevisions: {},
        threads: [],
        viewer: { canReview: true, memberId: "member", readOnlyReason: null },
      });
    return Response.json({}, { status: 503 });
  });
  return sent;
}

export async function openPage(session: SessionReviewSession, props?: Partial<PageProps>) {
  cleanup();
  const view = render(sessionPage(session, props));
  await settle(2);
  return view;
}

/** What the stage timeline says about every stage. */
export const timeline = () =>
  screen
    .getAllByRole("button", { hidden: true, name: /^(Plan|Build|Ship): / })
    .map((stage) => stage.getAttribute("aria-label"));

export const button = (name: RegExp | string) =>
  screen.queryByRole<HTMLButtonElement>("button", { hidden: true, name });

/** Writes a note and sends it back with the artifact; the answer decides what happens next. */
export async function requestChanges(note: string) {
  // The composer is a lazy chunk; loading it here keeps the wait independent of the clock.
  await import("./session-feedback-sheet");
  fireEvent.click(button(/^Request changes/)!);
  await settle(4);
  fireEvent.change(screen.getByLabelText("Feedback for Wallie"), { target: { value: note } });
  fireEvent.click(button(/^Queue rerun/)!);
  await settle(2);
}
