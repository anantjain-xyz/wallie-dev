// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import type { SessionReviewSession } from "@/features/sessions/detail/data";
import { SessionInspector } from "@/features/sessions/detail/session-inspector";

afterEach(cleanup);

const session: SessionReviewSession = {
  archivedAt: null,
  artifacts: [],
  attachments: [],
  createdAt: "2026-07-17T10:00:00.000Z",
  currentArtifactId: null,
  currentArtifactVersion: 1,
  currentStageId: "stage-plan",
  currentStageSlug: "plan",
  id: "11111111-1111-4111-8111-111111111111",
  linearIssueId: null,
  linearIssueUrl: null,
  number: 1,
  phaseCompletions: [],
  phaseStatus: "awaiting_review",
  pipeline: { stages: [] },
  promptMd: "",
  pullRequests: [],
  rejectionCount: 0,
  title: "Session",
  updatedAt: "2026-07-17T11:00:00.000Z",
};

const pullRequests = fc.array(
  fc.record({
    pullRequestNumber: fc.option(fc.integer({ min: 1 })),
    pullRequestUrl: fc.option(fc.webUrl()),
  }),
  { maxLength: 3 },
);

describe("SessionInspector", () => {
  // Fix: d0d851d5 (#124)
  it("starts the session context row with its links when there are any and never with an empty box", () => {
    fc.assert(
      fc.property(
        fc.option(fc.webUrl()),
        pullRequests,
        fc.boolean(),
        fc.boolean(),
        (url, links, hasPrompt, unlinked) => {
          cleanup();
          const linearIssueUrl = unlinked ? null : url;
          const linked = !unlinked && (url !== null || links.some((link) => link.pullRequestUrl));
          const item: SessionReviewSession = {
            ...session,
            linearIssueId: linearIssueUrl ? "WAL-1" : null,
            linearIssueUrl,
            promptMd: hasPrompt ? "Build it" : "",
            pullRequests: (unlinked ? [] : links).map((link, index) => ({
              ...link,
              branchName: `wallie/${index}`,
              id: `pr-${index}`,
              isDraft: null,
              pullRequestState: null,
              repositoryFullName: null,
              repositoryHtmlUrl: null,
              updatedAt: session.updatedAt,
            })),
          };
          const view = render(
            <SessionInspector
              creatorDisplayName={null}
              initialNow={session.updatedAt}
              repository={null}
              session={item}
            />,
          );
          const row = view.getByRole("button", { name: "Conversation" }).parentElement!;
          for (const child of row.children) expect(child.textContent?.trim()).not.toBe("");
          expect(row.firstElementChild!.querySelector("a") !== null).toBe(linked);
        },
      ),
      { numRuns: 30 },
    );
  });
});
