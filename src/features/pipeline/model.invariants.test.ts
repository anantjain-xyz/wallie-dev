import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { encodePipelineDashboardCursor } from "@/features/pipeline/cursor";
import {
  createPipelineBoardState,
  pipelineBoardReducer,
  pipelineRecoveryNeedsFollowup,
  type PipelineRecoveryChanges,
} from "@/features/pipeline/model";
import {
  PIPELINE_DASHBOARD_PAGE_SIZE,
  type PipelineBoardState,
  type PipelineDashboardCard,
  type PipelineDashboardLane,
} from "@/features/pipeline/types";
import type { SessionPullRequestLink } from "@/features/sessions/types";

const STAGES = [
  { pipelineId: "pipeline-a", stageId: "plan" },
  { pipelineId: "pipeline-a", stageId: "build" },
  { pipelineId: "pipeline-b", stageId: "review" },
] as const;

function card(
  id: string,
  stage: number,
  overrides: Partial<PipelineDashboardCard> = {},
): PipelineDashboardCard {
  return {
    createdAt: "2026-07-17T00:00:00.000Z",
    currentStageId: STAGES[stage]!.stageId,
    id,
    latestRunId: null,
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number: 1,
    phaseStatus: "in_progress",
    pipelineId: STAGES[stage]!.pipelineId,
    pullRequests: [],
    rejectionCount: 0,
    title: id,
    updatedAt: "2026-07-17T00:00:00.000Z",
    workspaceId: "workspace",
    ...overrides,
  };
}

/** The bounded first page the server sends for a lane that holds these sessions. */
function serverLane(stage: number, cards: PipelineDashboardCard[]): PipelineDashboardLane {
  const { pipelineId, stageId } = STAGES[stage]!;
  return {
    cards: cards.slice(0, PIPELINE_DASHBOARD_PAGE_SIZE),
    cursor:
      cards.length > PIPELINE_DASHBOARD_PAGE_SIZE
        ? encodePipelineDashboardCursor({ pipelineId, stageId })
        : null,
    description: "",
    id: stageId,
    name: stageId,
    pipeline: { id: pipelineId, isDefault: true, name: pipelineId },
    position: stage,
    slug: stageId,
    totalCount: cards.length,
  };
}

const stageIndex = fc.nat({ max: STAGES.length - 1 });
const laneSize = fc.oneof(
  { arbitrary: fc.constantFrom(0, 1, 3), weight: 1 },
  {
    arbitrary: fc.constantFrom(
      PIPELINE_DASHBOARD_PAGE_SIZE - 1,
      PIPELINE_DASHBOARD_PAGE_SIZE,
      PIPELINE_DASHBOARD_PAGE_SIZE + 4,
    ),
    weight: 3,
  },
);
// Often the session that arrived last (-1), which a full lane counts without loading it.
const knownSession = fc.oneof(fc.constant(-1), fc.nat());
const boardEvent = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("insert" as const), stage: stageIndex }), weight: 3 },
  {
    arbitrary: fc.record({
      kind: fc.constant("move" as const),
      pick: knownSession,
      stage: stageIndex,
    }),
    weight: 3,
  },
  { arbitrary: fc.record({ kind: fc.constant("remove" as const), pick: knownSession }), weight: 2 },
);

function recoveryChanges(input: Partial<PipelineRecoveryChanges>): PipelineRecoveryChanges {
  return {
    insertedSessionIds: new Set(),
    pullRequests: new Map(),
    runs: new Map(),
    sessions: new Map(),
    ...input,
  };
}

describe("pipeline board model invariants", () => {
  // Fix: 16f26250 (#260)
  it("counts every session a lane owns and offers another page exactly while some of them are not loaded", () => {
    fc.assert(
      fc.property(
        fc.tuple(laneSize, laneSize, laneSize),
        fc.array(boardEvent, { maxLength: 12, minLength: 1 }),
        (sizes, events) => {
          const owned = sizes.map((size, stage) =>
            Array.from({ length: size }, (_, index) => card(`lane-${stage}-${index}`, stage)),
          );
          let board: PipelineBoardState = createPipelineBoardState(
            owned.map((cards, stage) => serverLane(stage, cards)),
          );
          const totals = [...sizes];
          // Sessions the board has been told about: the loaded ones plus every live insert.
          const known = new Map(
            owned.flatMap((cards, stage) =>
              cards
                .slice(0, PIPELINE_DASHBOARD_PAGE_SIZE)
                .map(({ id }): [string, number] => [id, stage]),
            ),
          );

          events.forEach((event, step) => {
            if (event.kind === "insert") {
              const id = `live-${step}`;
              board = pipelineBoardReducer(board, {
                card: card(id, event.stage),
                isInsert: true,
                type: "upsert",
              });
              known.set(id, event.stage);
              totals[event.stage]! += 1;
            } else if (known.size > 0) {
              const [id, stage] = [...known].at(event.pick % known.size)!;
              totals[stage]! -= 1;
              if (event.kind === "remove") {
                board = pipelineBoardReducer(board, { cardId: id, type: "remove" });
                known.delete(id);
              } else {
                board = pipelineBoardReducer(board, {
                  card: card(id, event.stage),
                  isInsert: false,
                  type: "upsert",
                });
                known.set(id, event.stage);
                totals[event.stage]! += 1;
              }
            }

            board.lanes.forEach((lane, stage) => {
              expect(lane.totalCount).toBe(totals[stage]);
              expect(lane.cursor !== null).toBe(lane.totalCount > lane.cardIds.length);
              for (const id of lane.cardIds.filter((cardId) => known.has(cardId)))
                expect(known.get(id)).toBe(stage);
            });
          });
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: d1c8621d (#428)
  it("asks for another refresh exactly when a session changed during the read is missing from the snapshot or sits in a stage it lacks", () => {
    const ids = ["s1", "s2", "s3", "s4"] as const;
    fc.assert(
      fc.property(
        fc.subarray([...ids]),
        fc.dictionary(fc.constantFrom(...ids), fc.option(stageIndex, { nil: null }), {
          maxKeys: 3,
        }),
        fc.subarray([0, 1, 2], { minLength: 1 }),
        fc.infiniteStream(stageIndex),
        (snapshotIds, changed, loadedStages, placement) => {
          const homes = new Map(
            snapshotIds.map((id) => [
              id,
              loadedStages[placement.next().value! % loadedStages.length]!,
            ]),
          );
          const lanes = loadedStages.map((stage) =>
            serverLane(
              stage,
              [...homes].filter(([, home]) => home === stage).map(([id]) => card(id, stage)),
            ),
          );
          const changes = Object.entries(changed);

          expect(
            pipelineRecoveryNeedsFollowup(
              lanes,
              recoveryChanges({
                sessions: new Map(
                  changes.map(([id, stage]) => [id, stage === null ? null : card(id, stage)]),
                ),
              }),
            ),
          ).toBe(
            changes.some(
              ([id, stage]) =>
                !homes.has(id as (typeof ids)[number]) ||
                (stage !== null && !loadedStages.includes(stage)),
            ),
          );
        },
      ),
      { numRuns: 500 },
    );
  });

  // Fix: d1c8621d (#428)
  it("shows the pull requests recorded during a refresh on every card of the snapshot, loaded before it or not", () => {
    const ids = ["s1", "s2", "s3", "s4", "s5"];
    const pullRequests = (label: string) =>
      fc.array(fc.integer({ max: 99, min: 1 }), { maxLength: 3 }).map((numbers) =>
        numbers.map(
          (number, index): SessionPullRequestLink => ({
            id: `${label}-${index}`,
            pullRequestNumber: number,
            pullRequestUrl: `https://github.com/acme/repo/pull/${number}`,
          }),
        ),
      );
    fc.assert(
      fc.property(
        fc.tuple(
          ...ids.map((id) =>
            fc.record({
              before: fc.option(stageIndex, { nil: null }),
              fetched: fc.option(pullRequests("fetched"), { nil: null }),
              id: fc.constant(id),
              snapshot: fc.option(fc.tuple(stageIndex, pullRequests("snapshot")), { nil: null }),
            }),
          ),
        ),
        (sessions) => {
          let board = createPipelineBoardState(
            STAGES.map((_, stage) =>
              serverLane(
                stage,
                sessions.filter(({ before }) => before === stage).map(({ id }) => card(id, stage)),
              ),
            ),
          );
          const fetched = new Map(
            sessions.flatMap(({ fetched: found, id }) => (found ? [[id, found] as const] : [])),
          );
          // Each lookup that finishes mid-refresh is applied to the current board and remembered.
          for (const [sessionId, found] of fetched)
            board = pipelineBoardReducer(board, {
              pullRequests: found,
              sessionId,
              type: "update-pull-requests",
            });
          board = pipelineBoardReducer(board, {
            changes: recoveryChanges({ pullRequests: fetched }),
            lanes: STAGES.map((_, stage) =>
              serverLane(
                stage,
                sessions.flatMap(({ id, snapshot }) =>
                  snapshot?.[0] === stage ? [card(id, stage, { pullRequests: snapshot[1] })] : [],
                ),
              ),
            ),
            type: "recover",
          });

          expect(
            Object.fromEntries(
              Object.values(board.cardsById).map((shown) => [shown.id, shown.pullRequests]),
            ),
          ).toEqual(
            Object.fromEntries(
              sessions.flatMap(({ fetched: found, id, snapshot }) =>
                snapshot ? [[id, found ?? snapshot[1]]] : [],
              ),
            ),
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
