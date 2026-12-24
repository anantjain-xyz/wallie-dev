// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OPEN_REVIEW_COMMENTS_EVENT } from "@/features/sessions/review/open-comments";

import type { BlockingReviewTarget } from "./blocking-review-target";
import { reviewEvidenceDeliverySchema } from "./review-evidence-contracts";
import { SessionReviewEvidenceView } from "./session-review-evidence";

vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

const sessionId = "11111111-1111-4111-8111-111111111111";
const uuid = (group: number, index: number) =>
  `${group}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

function delivery(overrides: Record<string, unknown>) {
  const dimensions = ["githubAccess", "identity", "checks", "reviews", "evidence", "mergeability"];
  return reviewEvidenceDeliverySchema.parse({
    approvalGated: true,
    artifactBlockingCount: 0,
    checks: [],
    evaluation: {
      blockers: [],
      dimensions: {
        ...Object.fromEntries(dimensions.map((name) => [name, "passed"])),
        threads: "blocked",
      },
      state: "blocked",
      summary: null,
    },
    evidence: null,
    finalStage: true,
    observationStale: false,
    policyRevisionId: uuid(3, 0),
    pr: null,
    refresh: { canRefresh: true, lastErrorCode: null, status: "current", updatedAt: null },
    requirements: {
      deliveryMode: "code",
      freshnessSeconds: 3600,
      minimumApprovals: 0,
      requireArtifactApprovalForDelivery: true,
      requireCodeOwnerReview: false,
      requireResolvedThreads: true,
      requiredChecks: [],
      requiredEvidence: [],
      version: 1,
    },
    review: null,
    sourceObservationId: null,
    ...overrides,
  });
}

const view = (value: ReturnType<typeof delivery>) => (
  <SessionReviewEvidenceView
    evidence={{ error: null, loading: false, refresh: async () => null, value }}
    historical={false}
    initialNow="2026-12-10T10:00:00Z"
    sessionId={sessionId}
  />
);

beforeEach(() => vi.stubGlobal("fetch", async () => Response.json({}, { status: 503 })));
afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
});

describe("delivery readiness on the session page", () => {
  const target: fc.Arbitrary<BlockingReviewTarget> = fc
    .record({
      artifact: fc.nat({ max: 3 }),
      artifactVersion: fc.integer({ min: 1, max: 9 }),
      stageSlug: fc.constantFrom("plan", "build"),
      thread: fc.nat({ max: 3 }),
    })
    .map(({ artifact, thread, ...rest }) => ({
      ...rest,
      artifactId: uuid(4, artifact),
      threadId: uuid(5, artifact * 10 + thread),
    }));

  // Fix: 524638b3 (#599)
  it("opens the blocking request the server named, on its own artifact and version, whichever thread is selected on the page", async () => {
    /** The artifact on screen would answer the page-wide event with its own comments. */
    const ambientComments = vi.fn();
    window.addEventListener(OPEN_REVIEW_COMMENTS_EVENT, ambientComments);
    await fc.assert(
      fc.asyncProperty(
        // Later targets arrive with a refresh while the panel is already mounted.
        fc.array(target, { minLength: 1, maxLength: 2 }),
        fc.option(target),
        fc.nat({ max: 1 }),
        async (targets, selected, button) => {
          cleanup();
          ambientComments.mockClear();
          const page = new URLSearchParams(
            selected
              ? { artifactId: selected.artifactId, reviewThread: selected.threadId }
              : undefined,
          );
          window.history.replaceState({}, "", `/w/acme/sessions/1?${page}`);
          const thread = (id: string) => ({
            anchor: null,
            artifact_id: uuid(4, Math.floor(Number(id.slice(-12)) / 10)),
            artifact_version: 1,
            author_label: "Alex",
            author_member_id: uuid(6, 0),
            created_at: "2026-12-10T10:00:00Z",
            id,
            kind: "blocking",
            revision: 1,
            session_id: sessionId,
            stage_id: uuid(7, 0),
            stage_slug: "plan",
            status: "open",
            updated_at: "2026-12-10T10:00:00Z",
            workspace_id: uuid(8, 0),
          });
          vi.stubGlobal("fetch", async (input: string) => {
            const { pathname } = new URL(input, "https://wallie.test");
            if (pathname.endsWith("/comments"))
              return Response.json({ comments: [], nextCursor: null });
            const id = /\/reviews\/([^/]+)$/.exec(pathname)?.[1];
            if (id) return Response.json({ submittedThreadRevision: null, thread: thread(id) });
            return Response.json({
              counts: { blocking: 1, open: 1, total: 1 },
              nextCursor: null,
              reviewRevision: 1,
              submittedThreadRevisions: {},
              threads: [],
              viewer: { canReview: true, memberId: uuid(6, 0), readOnlyReason: null },
            });
          });
          const blocked = (artifactBlockingTarget: BlockingReviewTarget) => {
            const value = delivery({ artifactBlockingCount: 1, artifactBlockingTarget });
            value.evaluation.blockers = [{ code: "artifact_blocking_feedback_open" }];
            return view(value);
          };
          const page_ = render(blocked(targets[0]));
          for (const expected of targets) {
            page_.rerender(blocked(expected));
            const buttons = screen.getAllByRole("button", { name: "Open blocking request" });
            expect(buttons).toHaveLength(2);
            fireEvent.click(buttons[button]);
            expect(ambientComments).not.toHaveBeenCalled();
            await waitFor(() => {
              const panel = within(screen.getByRole("region", { name: "Blocking request" }));
              const link = panel.getByRole("link", { name: "Thread link" });
              const opened = new URL(link.getAttribute("href")!, "https://wallie.test")
                .searchParams;
              expect(Object.fromEntries(opened)).toMatchObject({
                artifactId: expected.artifactId,
                artifactVersion: String(expected.artifactVersion),
                reviewThread: expected.threadId,
              });
            });
          }
        },
      ),
      // Each miss waits a second, so shrinking would hide the failure behind a test timeout.
      { numRuns: 15, endOnFailure: true },
    );
    window.removeEventListener(OPEN_REVIEW_COMMENTS_EVENT, ambientComments);
  });

  // Fix: 81823bcc (#1118)
  it("lists exactly the unresolved items of a released hold as open", () => {
    const code = fc.constantFrom(
      "github_check_pending",
      "github_workflow_pending",
      "github_check_failed",
    );
    const blockers = fc.uniqueArray(
      fc.record({
        class: fc.constant("wait"),
        code,
        requirement: fc.stringMatching(/^check-[a-z]{4}$/),
        resolved: fc.boolean(),
      }),
      { maxLength: 6, selector: (blocker) => blocker.requirement },
    );
    fc.assert(
      fc.property(
        blockers,
        fc.constantFrom("timed_out", "fail_open", "released_by_member", "repair_started"),
        (recorded, outcome) => {
          cleanup();
          render(
            view(
              delivery({
                reviewHold: {
                  blockers: recorded,
                  deadlineAt: "2026-12-10T09:30:00Z",
                  observedAt: "2026-12-10T09:30:00Z",
                  outcome,
                  releasedAt: "2026-12-10T09:30:00Z",
                  startedAt: "2026-12-10T09:00:00Z",
                  status: "released",
                },
              }),
            ),
          );
          const shown = screen
            .queryAllByRole("list", { name: "Open items when review opened" })
            .flatMap((list) => within(list).getAllByRole("listitem"))
            .map((item) => /check-[a-z]{4}/.exec(item.textContent!)?.[0]);
          expect(shown).toEqual(
            recorded.filter(({ resolved }) => !resolved).map(({ requirement }) => requirement),
          );
        },
      ),
      { numRuns: 30 },
    );
  });
});
