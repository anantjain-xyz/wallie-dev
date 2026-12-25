import { describe, expect, it } from "vitest";

import { encodePipelineDashboardCursor } from "@/features/pipeline/cursor";
import { createPipelineBoardState, pipelineBoardReducer } from "@/features/pipeline/model";
import type { PipelineDashboardCard, PipelineDashboardLane } from "@/features/pipeline/types";

const PIPELINE_ID = "10000000-0000-4000-8000-000000000001";
const PLAN_STAGE_ID = "20000000-0000-4000-8000-000000000001";
const BUILD_STAGE_ID = "20000000-0000-4000-8000-000000000002";

function card(
  number: number,
  stageId = PLAN_STAGE_ID,
  phaseStatus: PipelineDashboardCard["phaseStatus"] = "in_progress",
  updatedAt = `2026-07-17T${String(number).padStart(2, "0")}:00:00Z`,
): PipelineDashboardCard {
  return {
    createdAt: updatedAt,
    currentStageId: stageId,
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    latestRunId: null,
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number,
    phaseStatus,
    pipelineId: PIPELINE_ID,
    pullRequests: [],
    rejectionCount: 0,
    title: `Session ${number}`,
    updatedAt,
    workspaceId: "30000000-0000-4000-8000-000000000001",
  };
}

function lane(id: string, name: string, cards: PipelineDashboardCard[]): PipelineDashboardLane {
  return {
    cards,
    cursor: "page-1",
    description: `${name} the work.`,
    id,
    name,
    pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
    position: id === PLAN_STAGE_ID ? 1 : 2,
    slug: name.toLowerCase(),
    totalCount: cards.length,
  };
}

function board() {
  return createPipelineBoardState([
    lane(PLAN_STAGE_ID, "Plan", [card(1), card(2)]),
    lane(BUILD_STAGE_ID, "Build", [card(3, BUILD_STAGE_ID)]),
  ]);
}

describe("pipelineBoardReducer", () => {
  it("keeps fetched PRs when recovery introduces their previously unloaded card", () => {
    const pullRequests = [
      { id: "pr", pullRequestNumber: 42, pullRequestUrl: "https://github.com/acme/repo/pull/42" },
    ];
    const next = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [lane(PLAN_STAGE_ID, "Plan", [card(4)])],
      changes: {
        sessions: new Map(),
        insertedSessionIds: new Set(),
        runs: new Map(),
        pullRequests: new Map([[card(4).id, pullRequests]]),
      },
    });
    expect(next.cardsById[card(4).id]?.pullRequests).toEqual(pullRequests);
    const removed = pipelineBoardReducer(next, {
      type: "recover",
      lanes: [lane(PLAN_STAGE_ID, "Plan", [{ ...card(4), pullRequests }])],
      changes: {
        sessions: new Map(),
        insertedSessionIds: new Set(),
        runs: new Map(),
        pullRequests: new Map([[card(4).id, []]]),
      },
    });
    expect(removed.cardsById[card(4).id]?.pullRequests).toEqual([]);
  });

  it("recovers independent changes while retaining only concurrent session changes", () => {
    const live = {
      ...card(1),
      title: "Live title",
      updatedAt: "2026-07-19T00:00:00Z",
      latestRunId: "old-run",
      latestRunStatus: "running" as const,
    };
    const next = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [lane(PLAN_STAGE_ID, "Plan", [card(1)]), lane(BUILD_STAGE_ID, "Build", [])],
      changes: {
        insertedSessionIds: new Set(),
        sessions: new Map([[live.id, live]]),
        runs: new Map(),
        pullRequests: new Map(),
      },
    });
    expect(next.cardsById[live.id]?.title).toBe("Live title");
    expect(next.cardsById[live.id]?.latestRunId).toBeNull();
    expect(next.cardsById[card(2).id]).toBeUndefined();
    expect(next.cardsById[card(3).id]).toBeUndefined();
  });

  it("takes an omitted title from the snapshot, then the board, and never shows a blank one", () => {
    const untitled = (number: number) => ({
      ...card(number),
      title: undefined,
      updatedAt: "2026-07-19T00:00:00Z",
    });
    const next = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [
        {
          ...lane(PLAN_STAGE_ID, "Plan", [{ ...card(1), title: "Renamed while offline" }]),
          totalCount: 20,
        },
      ],
      changes: {
        insertedSessionIds: new Set(),
        sessions: new Map([1, 2, 9].map((number) => [card(number).id, untitled(number)])),
        runs: new Map(),
        pullRequests: new Map(),
      },
    });
    expect(next.cardsById[card(1).id]).toMatchObject({
      title: "Renamed while offline",
      updatedAt: "2026-07-19T00:00:00Z",
    });
    expect(next.cardsById[card(2).id]?.title).toBe("Session 2");
    expect(next.cardsById[card(9).id]).toBeUndefined();
    expect(next.lanes[0]?.totalCount).toBe(20);
  });

  it("does not resurrect a card deleted during recovery or overwrite a newer snapshot", () => {
    const newer = { ...card(2), title: "Newer", updatedAt: "2026-07-19T00:00:00Z" };
    const next = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [lane(PLAN_STAGE_ID, "Plan", [card(1), newer])],
      changes: {
        insertedSessionIds: new Set(),
        sessions: new Map([
          [card(1).id, null],
          [card(2).id, card(2)],
        ]),
        runs: new Map(),
        pullRequests: new Map(),
      },
    });
    expect(next.cardsById[card(1).id]).toBeUndefined();
    expect(next.cardsById[card(2).id]?.title).toBe("Newer");
    expect(next.lanes[0]?.totalCount).toBe(1);
  });

  it("retains concurrent run updates without losing refreshed session fields", () => {
    const current = pipelineBoardReducer(board(), {
      type: "update-run",
      sessionId: card(1).id,
      runId: "new-run",
      runStatus: "running",
      isInsert: true,
    });
    const next = pipelineBoardReducer(current, {
      type: "recover",
      lanes: [lane(PLAN_STAGE_ID, "Plan", [{ ...card(1), title: "Refreshed" }])],
      changes: {
        insertedSessionIds: new Set(),
        sessions: new Map(),
        runs: new Map([[card(1).id, { runId: "new-run", runStatus: "running", isInsert: true }]]),
        pullRequests: new Map(),
      },
    });
    expect(next.cardsById[card(1).id]).toMatchObject({
      title: "Refreshed",
      latestRunId: "new-run",
      latestRunStatus: "running",
    });
  });

  it("counts a new session arriving after a partial recovery snapshot", () => {
    const next = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [{ ...lane(PLAN_STAGE_ID, "Plan", [card(1)]), totalCount: 20 }],
      changes: {
        sessions: new Map([[card(4).id, card(4)]]),
        insertedSessionIds: new Set([card(4).id]),
        runs: new Map(),
        pullRequests: new Map(),
      },
    });
    expect(next.lanes[0]?.totalCount).toBe(21);
    const alreadyIncluded = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [{ ...lane(PLAN_STAGE_ID, "Plan", [card(1), card(4)]), totalCount: 21 }],
      changes: {
        sessions: new Map([[card(4).id, card(4)]]),
        insertedSessionIds: new Set([card(4).id]),
        runs: new Map(),
        pullRequests: new Map(),
      },
    });
    expect(alreadyIncluded.lanes[0]?.totalCount).toBe(21);
  });

  it("does not double count a concurrent update to an off-page card", () => {
    const next = pipelineBoardReducer(board(), {
      type: "recover",
      lanes: [{ ...lane(PLAN_STAGE_ID, "Plan", [card(1)]), totalCount: 20 }],
      changes: {
        insertedSessionIds: new Set(),
        sessions: new Map([[card(2).id, card(2)]]),
        runs: new Map(),
        pullRequests: new Map(),
      },
    });
    expect(next.lanes[0]?.totalCount).toBe(20);
    expect(next.cardsById[card(2).id]).toBeDefined();
  });

  it("normalizes cards once into an ID map and ordered per-lane ID arrays", () => {
    const duplicated = card(1);
    const state = createPipelineBoardState([
      lane(PLAN_STAGE_ID, "Plan", [duplicated]),
      lane(BUILD_STAGE_ID, "Build", [duplicated, card(3, BUILD_STAGE_ID)]),
    ]);

    expect(Object.keys(state.cardsById)).toEqual([duplicated.id, card(3).id]);
    expect(state.lanes[0]?.cardIds).toEqual([duplicated.id]);
    expect(state.lanes[1]?.cardIds).toEqual([card(3).id]);
  });

  it("inserts one entity and changes only the target lane", () => {
    const initial = board();
    const inserted = card(4, BUILD_STAGE_ID, "awaiting_review");
    const next = pipelineBoardReducer(initial, { card: inserted, isInsert: true, type: "upsert" });

    expect(next.cardsById[inserted.id]).toBe(inserted);
    expect(next.lanes[0]).toBe(initial.lanes[0]);
    expect(next.lanes[1]?.cardIds).toEqual([inserted.id, card(3).id]);
    expect(next.lanes[1]?.totalCount).toBe(2);
  });

  it("updates and reorders one entity without rebuilding unrelated lanes or cards", () => {
    const initial = board();
    const unchanged = initial.cardsById[card(2).id];
    const updated = {
      ...initial.cardsById[card(1).id]!,
      phaseStatus: "awaiting_review" as const,
      title: "Session 1 updated",
      updatedAt: "2026-07-18T01:00:00Z",
    };
    const next = pipelineBoardReducer(initial, { card: updated, isInsert: false, type: "upsert" });

    expect(next.cardsById[updated.id]).toBe(updated);
    expect(next.cardsById[card(2).id]).toBe(unchanged);
    expect(next.lanes[0]).not.toBe(initial.lanes[0]);
    expect(next.lanes[1]).toBe(initial.lanes[1]);
    expect(next.lanes[0]?.cardIds[0]).toBe(updated.id);
  });

  it("moves one entity with stable ordering and changes only source and destination lanes", () => {
    const auditStageId = "20000000-0000-4000-8000-000000000003";
    const initial = createPipelineBoardState([
      ...[
        lane(PLAN_STAGE_ID, "Plan", [card(1), card(2)]),
        lane(BUILD_STAGE_ID, "Build", [card(3, BUILD_STAGE_ID)]),
      ],
      lane(auditStageId, "Audit", [card(9, auditStageId)]),
    ]);
    const moved = {
      ...initial.cardsById[card(1).id]!,
      currentStageId: BUILD_STAGE_ID,
      updatedAt: "2026-07-18T06:00:00Z",
    };
    const next = pipelineBoardReducer(initial, { card: moved, isInsert: false, type: "upsert" });

    expect(next.lanes[0]?.cardIds).toEqual([card(2).id]);
    expect(next.lanes[1]?.cardIds).toEqual([moved.id, card(3).id]);
    expect(next.lanes[2]).toBe(initial.lanes[2]);
    expect(next.lanes[0]?.totalCount).toBe(1);
    expect(next.lanes[1]?.totalCount).toBe(2);
  });

  it("removes one entity and changes only its source lane", () => {
    const initial = board();
    const next = pipelineBoardReducer(initial, { cardId: card(1).id, type: "remove" });

    expect(next.cardsById[card(1).id]).toBeUndefined();
    expect(next.lanes[0]?.cardIds).toEqual([card(2).id]);
    expect(next.lanes[0]?.totalCount).toBe(1);
    expect(next.lanes[1]).toBe(initial.lanes[1]);
  });

  it("appends a cursor page to one lane without rebuilding other lanes", () => {
    const initial = board();
    const otherLane = initial.lanes[1];
    const otherCard = initial.cardsById[card(3).id];
    const appended = card(4);
    const next = pipelineBoardReducer(initial, {
      page: {
        cards: [appended],
        cursor: null,
        id: PLAN_STAGE_ID,
        pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
        totalCount: 3,
      },
      type: "append-page",
    });

    expect(next.lanes[0]?.cardIds).toContain(appended.id);
    expect(next.lanes[0]?.cursor).toBeNull();
    expect(next.lanes[1]).toBe(otherLane);
    expect(next.cardsById[card(3).id]).toBe(otherCard);
  });

  it("keeps a full visible slice bounded while incrementing its insert summary", () => {
    const cards = Array.from({ length: 25 }, (_, index) => card(index + 1));
    const initial = createPipelineBoardState([lane(PLAN_STAGE_ID, "Plan", cards)]);
    const inserted = card(99, PLAN_STAGE_ID, "awaiting_review");
    const next = pipelineBoardReducer(initial, { card: inserted, isInsert: true, type: "upsert" });

    expect(next.lanes[0]?.cardIds).toHaveLength(25);
    expect(next.lanes[0]?.totalCount).toBe(26);
    expect(next.cardsById[inserted.id]).toBeUndefined();
    expect(next.offPageCardLaneKeys[inserted.id]).toBe(`${PIPELINE_ID}:${PLAN_STAGE_ID}`);

    const removed = pipelineBoardReducer(next, { cardId: inserted.id, type: "remove" });
    expect(removed.lanes[0]?.totalCount).toBe(25);
    expect(removed.offPageCardLaneKeys[inserted.id]).toBeUndefined();
  });

  it("restores lane pagination when a realtime insert follows an exhausted full slice", () => {
    const cards = Array.from({ length: 25 }, (_, index) => card(index + 1));
    const exhaustedLane = { ...lane(PLAN_STAGE_ID, "Plan", cards), cursor: null };
    const initial = createPipelineBoardState([exhaustedLane]);
    const inserted = card(99, PLAN_STAGE_ID, "awaiting_review");
    const next = pipelineBoardReducer(initial, { card: inserted, isInsert: true, type: "upsert" });

    expect(next.lanes[0]?.cardIds).toEqual(initial.lanes[0]?.cardIds);
    expect(next.lanes[0]?.cursor).toBe(
      encodePipelineDashboardCursor({ pipelineId: PIPELINE_ID, stageId: PLAN_STAGE_ID }),
    );
    expect(next.lanes[0]?.totalCount).toBe(26);
    expect(next.offPageCardLaneKeys[inserted.id]).toBe(`${PIPELINE_ID}:${PLAN_STAGE_ID}`);

    const removed = pipelineBoardReducer(next, { cardId: inserted.id, type: "remove" });
    expect(removed.lanes[0]?.cardIds).toEqual(initial.lanes[0]?.cardIds);
    expect(removed.lanes[0]?.cursor).toBeNull();
    expect(removed.lanes[0]?.totalCount).toBe(25);
  });

  it("preserves off-page ownership through an unrelated lane reconciliation", () => {
    const cards = Array.from({ length: 25 }, (_, index) => card(index + 1));
    const initial = createPipelineBoardState([lane(PLAN_STAGE_ID, "Plan", cards)]);
    const inserted = card(99, PLAN_STAGE_ID, "awaiting_review");
    const withOffPageInsert = pipelineBoardReducer(initial, {
      card: inserted,
      isInsert: true,
      type: "upsert",
    });
    const reconciled = pipelineBoardReducer(withOffPageInsert, {
      invalidatedCardIds: new Set([card(100, BUILD_STAGE_ID).id]),
      lanes: [{ ...lane(PLAN_STAGE_ID, "Plan", cards), totalCount: 26 }],
      type: "reconcile",
    });

    expect(reconciled.offPageCardLaneKeys[inserted.id]).toBe(`${PIPELINE_ID}:${PLAN_STAGE_ID}`);

    const removed = pipelineBoardReducer(reconciled, { cardId: inserted.id, type: "remove" });
    expect(removed.lanes[0]?.totalCount).toBe(25);
    expect(removed.offPageCardLaneKeys[inserted.id]).toBeUndefined();
  });

  it("keeps a live card in its newer lane when an older snapshot is reconciled", () => {
    const initial = board();
    const moved = {
      ...initial.cardsById[card(1).id]!,
      currentStageId: BUILD_STAGE_ID,
      updatedAt: "2026-07-19T00:00:00Z",
    };
    const live = pipelineBoardReducer(
      pipelineBoardReducer(initial, { card: moved, isInsert: false, type: "upsert" }),
      { cardId: card(2).id, type: "remove" },
    );
    const next = pipelineBoardReducer(live, {
      lanes: [
        lane(PLAN_STAGE_ID, "Plan", [card(1), card(2)]),
        lane(BUILD_STAGE_ID, "Build", [card(3, BUILD_STAGE_ID)]),
      ],
      removedCards: new Map([[card(2).id, null]]),
      type: "reconcile",
    });

    expect(next.lanes.map((item) => item.cardIds)).toEqual([[], [moved.id, card(3).id]]);
    expect(next.lanes.map((item) => item.totalCount)).toEqual([0, 2]);
    expect(next.cardsById[moved.id]).toBe(moved);
  });

  it("takes missed run and PR changes from a snapshot whose session row is older", () => {
    const pullRequest = {
      id: "pr-1",
      pullRequestNumber: 7,
      pullRequestUrl: "https://example.test/7",
    };
    const snapshotCard = {
      ...card(1),
      latestRunId: "run-2",
      latestRunStatus: "running" as const,
      pullRequests: [pullRequest],
    };
    const lanes = [lane(PLAN_STAGE_ID, "Plan", [snapshotCard, card(2)])];
    const renamed = { ...card(1), title: "Renamed", updatedAt: "2026-07-19T00:00:00Z" };
    const live = pipelineBoardReducer(board(), { card: renamed, isInsert: false, type: "upsert" });

    const repaired = pipelineBoardReducer(live, { lanes, type: "reconcile" });
    expect(repaired.cardsById[renamed.id]).toEqual({
      ...snapshotCard,
      title: "Renamed",
      updatedAt: renamed.updatedAt,
    });

    // A run or PR change that did arrive live is newer than the same snapshot.
    const updated = pipelineBoardReducer(
      pipelineBoardReducer(live, {
        isInsert: true,
        runId: "run-3",
        runStatus: "queued",
        sessionId: renamed.id,
        type: "update-run",
      }),
      { pullRequests: [], sessionId: renamed.id, type: "update-pull-requests" },
    );
    expect(
      pipelineBoardReducer(updated, { lanes, type: "reconcile" }).cardsById[renamed.id],
    ).toMatchObject({ latestRunId: "run-3", pullRequests: [pullRequest], title: "Renamed" });
  });

  it.each([false, true])(
    "keeps a card that moved into a full lane when an older snapshot is reconciled (updated again: %s)",
    (updatedAgain) => {
      const buildCards = Array.from({ length: 25 }, (_, index) => card(index + 10, BUILD_STAGE_ID));
      const snapshot = [
        lane(PLAN_STAGE_ID, "Plan", [
          { ...card(1), updatedAt: updatedAgain ? "2026-07-19T12:00:00Z" : card(1).updatedAt },
        ]),
        lane(BUILD_STAGE_ID, "Build", buildCards),
      ];
      const moved = {
        ...card(1),
        currentStageId: BUILD_STAGE_ID,
        updatedAt: "2026-07-19T00:00:00Z",
      };
      let live = pipelineBoardReducer(createPipelineBoardState(snapshot), {
        card: moved,
        isInsert: false,
        type: "upsert",
      });
      if (updatedAgain) {
        live = pipelineBoardReducer(live, {
          card: { ...moved, updatedAt: "2026-07-20T00:00:00Z" },
          isInsert: false,
          type: "upsert",
        });
      }
      const next = pipelineBoardReducer(live, { lanes: snapshot, type: "reconcile" });

      expect(next.lanes.map((item) => item.totalCount)).toEqual([0, 26]);
      expect(next.lanes[0]?.cardIds).toEqual([]);
      expect(next.cardsById[moved.id]).toBeUndefined();
      expect(next.offPageCardLaneKeys[moved.id]).toBe(`${PIPELINE_ID}:${BUILD_STAGE_ID}`);
    },
  );

  it("keeps a full destination slice bounded when a loaded card moves into it", () => {
    const buildCards = Array.from({ length: 25 }, (_, index) =>
      card(
        index + 10,
        BUILD_STAGE_ID,
        "in_progress",
        `2026-07-17T00:${String(index).padStart(2, "0")}:00Z`,
      ),
    );
    const moving = card(1);
    const initial = createPipelineBoardState([
      lane(PLAN_STAGE_ID, "Plan", [moving]),
      lane(BUILD_STAGE_ID, "Build", buildCards),
    ]);
    const moved = { ...moving, currentStageId: BUILD_STAGE_ID };
    const next = pipelineBoardReducer(initial, { card: moved, isInsert: false, type: "upsert" });

    expect(next.lanes[0]?.cardIds).toEqual([]);
    expect(next.lanes[0]?.totalCount).toBe(0);
    expect(next.lanes[1]?.cardIds).toEqual(initial.lanes[1]?.cardIds);
    expect(next.lanes[1]?.totalCount).toBe(26);
    expect(next.cardsById[moved.id]).toBeUndefined();
    expect(next.offPageCardLaneKeys[moved.id]).toBe(`${PIPELINE_ID}:${BUILD_STAGE_ID}`);
  });

  it("preserves reducer-current pull requests across a stale session upsert", () => {
    const initial = board();
    const session = initial.cardsById[card(1).id]!;
    const pullRequests = [
      { id: "pr-1", pullRequestNumber: 260, pullRequestUrl: "https://github.com/example/pr/260" },
    ];
    const withPullRequests = pipelineBoardReducer(initial, {
      pullRequests,
      sessionId: session.id,
      type: "update-pull-requests",
    });
    const staleSessionEvent = { ...session, title: "Updated title" };
    const next = pipelineBoardReducer(withPullRequests, {
      card: staleSessionEvent,
      isInsert: false,
      type: "upsert",
    });

    expect(next.cardsById[session.id]?.title).toBe("Updated title");
    expect(next.cardsById[session.id]?.pullRequests).toBe(pullRequests);
  });

  it("preserves the pull requests of a card its lane cannot show across a stale session upsert", () => {
    const moving = card(1);
    const full = Array.from({ length: 25 }, (_, index) => card(index + 10, BUILD_STAGE_ID));
    const hidden = { ...moving, currentStageId: BUILD_STAGE_ID };
    const pullRequests = [
      { id: "pr-1", pullRequestNumber: 260, pullRequestUrl: "https://github.com/example/pr/260" },
    ];
    const upsert = (card: PipelineDashboardCard) =>
      ({ card, isInsert: false, type: "upsert" }) as const;
    let state = createPipelineBoardState([
      lane(PLAN_STAGE_ID, "Plan", [moving]),
      lane(BUILD_STAGE_ID, "Build", full),
    ]);
    state = pipelineBoardReducer(state, upsert(hidden));
    state = pipelineBoardReducer(state, {
      pullRequests,
      sessionId: moving.id,
      type: "update-pull-requests",
    });
    // Both events were built from the card as it was before its pull request was read.
    state = pipelineBoardReducer(state, upsert({ ...hidden, title: "Updated title" }));
    expect(state.cardsById[moving.id]).toBeUndefined();
    state = pipelineBoardReducer(state, upsert({ ...moving, title: "Updated title" }));
    expect(state.cardsById[moving.id]).toMatchObject({ pullRequests, title: "Updated title" });
  });

  it("merges run fields into reducer-current card state after a stage move", () => {
    const initial = board();
    const session = initial.cardsById[card(1).id]!;
    const moved = pipelineBoardReducer(initial, {
      card: {
        ...session,
        currentStageId: BUILD_STAGE_ID,
        title: "Moved session",
      },
      isInsert: false,
      type: "upsert",
    });
    const next = pipelineBoardReducer(moved, {
      isInsert: true,
      runId: "run-after-move",
      runStatus: "queued",
      sessionId: session.id,
      type: "update-run",
    });

    expect(next.cardsById[session.id]).toMatchObject({
      currentStageId: BUILD_STAGE_ID,
      latestRunId: "run-after-move",
      latestRunStatus: "queued",
      title: "Moved session",
    });
    expect(next.lanes[0]?.cardIds).not.toContain(session.id);
    expect(next.lanes[1]?.cardIds).toContain(session.id);
  });
});
