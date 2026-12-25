// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import {
  SessionActivityPlaceholder,
  useSessionActivityPresentation,
} from "@/features/sessions/detail/session-activity-presentation";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import {
  artifactId,
  button,
  minute,
  openPage,
  requestChanges,
  reviewableSession,
  serve,
  sessionId,
  sessionPage,
  settle,
  stages,
  timeline,
} from "./session-detail-page.fixtures";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: () => () => undefined,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = { on: () => channel };
    return { channel: () => channel, removeChannel: () => undefined };
  },
}));

setUpOverlayDom();

const phases: SessionPhaseStatus[] = ["approved", "awaiting_review", "in_progress", "rejected"];
const actions = ["approve", "reject"] as const;
type Generated<T> = T extends fc.Arbitrary<infer Value> ? Value : never;
const receipt = {
  feedbackBatchId: "batch",
  revisionGeneration: "job",
  revisionJobId: "job",
  revisionRunId: "run",
};
/** The answer the server gives for a decision that left the session in this phase and stage. */
const result = (phaseStatus: SessionPhaseStatus, stage: number, id = sessionId) => ({
  archivedAt: null,
  artifactVersion: 1,
  currentArtifactId: artifactId,
  currentStage: stages[stage],
  currentStageId: stages[stage]!.id,
  id,
  phaseStatus,
  rejectionCount: phaseStatus === "rejected" ? 1 : 0,
  updatedAt: minute(9),
  ...(phaseStatus === "rejected" ? receipt : {}),
});
const act = async (action: (typeof actions)[number]) => {
  if (action === "reject") return requestChanges("Keep the focus visible.");
  fireEvent.click(button(/^Approve Plan/)!);
  await settle();
};
const decisions = (sent: ReturnType<typeof serve>) =>
  sent.filter(({ path }) => path.endsWith("/phase-action"));
const says = (text: string) => screen.queryAllByText(text).length > 0;

/** Answers that never confirm a decision. */
const unconfirmedAnswer = fc.oneof(
  fc.constantFrom(408, 500, 502, 503, 504).map((status) => () => new Response(null, { status })),
  fc.constantFrom({}, null, { id: sessionId }).map((body) => () => Response.json(body)),
  fc.constant((): Response => {
    throw new TypeError("Failed to fetch");
  }),
);
/** Answers in which the server says it refused. */
const refusal = fc
  .record({
    code: fc.constantFrom("stale_version", "forbidden", "archived", undefined),
    status: fc.constantFrom(400, 401, 403, 404, 409, 422, 429),
  })
  .map(
    ({ code, status }) =>
      () =>
        Response.json({ code }, { status }),
  );

describe("session decisions", () => {
  // Fix: 62d73b2b (#140)
  it("sends at most one decision however often approve, request changes and queue rerun are clicked before the answer, and takes the next one after it", async () => {
    const click = fc.constantFrom(/^Approve Plan/, /^Request changes/, /^Queue rerun/);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...actions),
        fc.array(click, { maxLength: 6 }),
        async (action, clicks) => {
          const answers: ((response: Response) => void)[] = [];
          const sent = serve(() => new Promise<Response>((resolve) => answers.push(resolve)));
          await openPage(reviewableSession);
          await act(action);
          expect(decisions(sent)).toHaveLength(1);
          for (const name of [...clicks, /^Approve Plan/, /^Queue rerun/]) {
            for (const control of screen.queryAllByRole("button", { hidden: true, name }))
              fireEvent.click(control);
            await settle();
            expect(decisions(sent)).toHaveLength(1);
          }
          for (const answer of answers) answer(new Response(null, { status: 409 }));
          await settle(2);
          fireEvent.click(button(action === "approve" ? /^Approve Plan/ : /^Queue rerun/)!);
          await settle();
          expect(decisions(sent)).toHaveLength(2);
        },
      ),
      {
        examples: [
          ["approve", []],
          ["reject", []],
        ],
        numRuns: 8,
      },
    );
  });

  // Fix: c3dc1f27 (#873)
  it("shows the last confirmed stage and phase from the click on Approve until the server confirms, and still shows them when it refuses or the answer is lost", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(unconfirmedAnswer, refusal),
        fc.integer({ max: 3, min: 1 }),
        async (answer, stageCount) => {
          let release = () => {};
          const held = new Promise<void>((resolve) => (release = resolve));
          serve(async () => {
            await held;
            return answer();
          });
          await openPage({
            ...reviewableSession,
            pipeline: { stages: stages.slice(0, stageCount) },
          });
          const confirmed = timeline();
          await act("approve");
          expect(button("Approving…")).not.toBeNull();
          expect(timeline()).toEqual(confirmed);
          release();
          await settle(5);
          expect(button("Approving…")).toBeNull();
          expect(timeline()).toEqual(confirmed);
        },
      ),
      { numRuns: 10 },
    );
  });

  // Fix: c3dc1f27 (#873)
  it("sends a decision only for an awaiting, unarchived session whose current stage and version are the ones displayed", async () => {
    const states = fc.record({
      archived: fc.boolean(),
      phaseStatus: fc.constantFrom(...phases),
      sameStage: fc.boolean(),
      version: fc.integer({ max: 3, min: 1 }),
    });
    const reviewable = { archived: false, phaseStatus: "awaiting_review" as const };
    await fc.assert(
      fc.asyncProperty(states, fc.constantFrom(...actions), async (state, action) => {
        const sent = serve(() => new Response(null, { status: 409 }));
        await openPage({
          ...reviewableSession,
          archivedAt: state.archived ? minute(1) : null,
          currentArtifactVersion: state.version,
          currentStageId: state.sameStage ? stages[0]!.id : "stage the page does not know",
          phaseStatus: state.phaseStatus,
        });
        const current =
          !state.archived &&
          state.phaseStatus === "awaiting_review" &&
          state.sameStage &&
          state.version === reviewableSession.artifacts[0]!.version;
        const offered = action === "approve" ? /^Approve Plan/ : /^Request changes/;
        expect(button(offered)?.disabled ?? true).toBe(!current);
        if (current) await act(action);
        else
          for (const name of [/^Approve/, /^Request changes/])
            if (button(name)) fireEvent.click(button(name)!);
        await settle();
        expect(decisions(sent)).toHaveLength(current ? 1 : 0);
      }),
      {
        // An outdated version, an outdated stage and the current target.
        examples: actions.flatMap((action): [Generated<typeof states>, typeof action][] => [
          [{ ...reviewable, sameStage: true, version: 2 }, action],
          [{ ...reviewable, sameStage: false, version: 1 }, action],
          [{ ...reviewable, sameStage: true, version: 1 }, action],
        ]),
        numRuns: 18,
      },
    );
  });

  // Fix: 61a49908 (#544)
  it("sends a decision only for the current artifact by its id, however many artifacts share its stage and version, and none while that id is unknown", async () => {
    const twins = fc.record({
      // The first stored artifact is what a page that only knows stage and version would pick.
      current: fc.option(fc.integer({ max: 3, min: 1 }), { freq: 2 }),
      others: fc.integer({ max: 3, min: 1 }),
    });
    await fc.assert(
      fc.asyncProperty(twins, fc.constantFrom(...actions), async ({ current, others }, action) => {
        const artifacts = Array.from({ length: others + 1 }, (_, index) => ({
          ...reviewableSession.artifacts[0]!,
          id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
          // A structured body needs no request, so every artifact can be displayed at once.
          payload: { body: `Body ${index}` },
        }));
        const target = current === null ? null : artifacts[Math.min(current, others)]!.id;
        const sent = serve(() => new Response(null, { status: 409 }));
        await openPage({ ...reviewableSession, artifacts, currentArtifactId: target });
        if (target) await act(action);
        else
          for (const name of [/^Approve/, /^Request changes/])
            if (button(name)) fireEvent.click(button(name)!);
        await settle();
        expect(decisions(sent).map(({ body }) => body.artifactId)).toEqual(target ? [target] : []);
      }),
      {
        examples: actions.flatMap((action): [Generated<typeof twins>, typeof action][] => [
          [{ current: 1, others: 1 }, action],
          [{ current: null, others: 1 }, action],
        ]),
        numRuns: 10,
      },
    );
  });

  // Fix: c3dc1f27 (#873)
  it("ignores an otherwise valid answer that names another session, leaves the page as it was and reports the decision as not confirmed", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...actions),
        fc.uuid().filter((id) => id !== sessionId),
        fc.constantFrom(1, 2),
        async (action, otherId, stage) => {
          for (const id of [otherId, sessionId]) {
            serve(() =>
              Response.json(
                action === "approve" ? result("in_progress", stage, id) : result("rejected", 0, id),
              ),
            );
            await openPage(reviewableSession);
            const before = timeline();
            await act(action);
            await settle();
            const own = id === sessionId;
            expect(timeline().join() === before.join()).toBe(!own);
            const failure =
              action === "approve" ? "Approval not confirmed." : "Rerun not confirmed.";
            expect(says(failure)).toBe(!own);
          }
        },
      ),
      { numRuns: 6 },
    );
  });

  // Fix: 602aa53a (#925)
  it.each(phases.flatMap((phase) => stages.map((stage) => [phase, stage.position] as const)))(
    "reports an approval as done only when the answer has left the approved stage or completed the session: %s on stage %i",
    async (phaseStatus, stage) => {
      serve(() => Response.json(result(phaseStatus, stage)));
      await openPage(reviewableSession);
      await act("approve");
      await settle();
      const confirmed = phaseStatus === "approved" || stage !== 0;
      expect(says("Review approved.")).toBe(confirmed);
      expect(says("Approval not confirmed.")).toBe(!confirmed);
    },
  );

  // Fix: 602aa53a (#925)
  it("calls a rejection refused only when the server said so, and offers to retry the same submission whenever its fate is unknown", async () => {
    const accepted = fc.constantFrom(
      () => Response.json(result("rejected", 0)),
      () => Response.json({ ...receipt, reconciliationRequired: true }, { status: 202 }),
    );
    const outcome = fc.oneof(
      unconfirmedAnswer.map((answer) => ({ answer, kind: "unknown" })),
      refusal.map((answer) => ({ answer, kind: "refused" })),
      accepted.map((answer) => ({ answer, kind: "accepted" })),
    );
    await fc.assert(
      fc.asyncProperty(outcome, async ({ answer, kind }) => {
        const sent = serve(answer);
        await openPage(reviewableSession);
        await requestChanges("Keep the focus visible.");
        await settle(2);
        expect(says("Could not queue changes.")).toBe(kind === "refused");
        expect(says("Rerun not confirmed.")).toBe(kind === "unknown");
        expect(says("Changes queued.")).toBe(kind === "accepted");
        const retry = button("Retry same submission");
        expect(retry !== null).toBe(kind === "unknown");
        if (!retry) return;
        fireEvent.click(retry);
        await settle();
        const [first, second] = decisions(sent);
        expect(second?.body).toEqual(first?.body);
        expect(first?.body.feedbackSubmission).toMatchObject({ requestId: expect.any(String) });
      }),
      {
        examples: [
          [{ answer: () => new Response(null, { status: 503 }), kind: "unknown" }],
          [{ answer: () => Response.json({}), kind: "unknown" }],
        ],
        numRuns: 14,
      },
    );
  });

  // Fix: 1c2f58ad (#421)
  it("keeps a run stopped on screen while the stop is unanswered, whatever refreshed snapshots from before it arrive, and running again only once it is refused", async () => {
    /** Stands where the run history does, and shows the phase the page gives it. */
    function RunHistory() {
      const page = useSessionActivityPresentation();
      return (
        <SessionActivityPlaceholder>
          Phase: {page?.currentStage.phaseStatus}
        </SessionActivityPlaceholder>
      );
    }
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ max: 5, min: 0 }), { maxLength: 4, minLength: 1 }),
        fc.boolean(),
        async (snapshots, accepted) => {
          let answer: (response: Response) => void = () => {};
          serve(() => new Promise<Response>((resolve) => (answer = resolve)));
          const running = { ...reviewableSession, phaseStatus: "in_progress" as const };
          const props = {
            activity: <RunHistory />,
            latestRun: {
              createdAt: minute(0),
              id: "run",
              stageId: stages[0]!.id,
              status: "running" as const,
              updatedAt: minute(0),
            },
          };
          const view = await openPage(running, props);
          expect(says("Phase: in_progress")).toBe(true);
          fireEvent.click(button("Stop run")!);
          await settle();
          expect(says("Phase: rejected")).toBe(true);
          for (const at of snapshots) {
            view.rerender(sessionPage({ ...running, updatedAt: minute(at) }, props));
            await settle();
            expect(says("Phase: rejected")).toBe(true);
          }
          answer(
            accepted ? Response.json(result("rejected", 0)) : new Response(null, { status: 409 }),
          );
          await settle(2);
          expect(says(accepted ? "Phase: rejected" : "Phase: in_progress")).toBe(true);
        },
      ),
      { numRuns: 10 },
    );
  });
});
