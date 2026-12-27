import type {
  PipelineBoardLane,
  PipelineBoardState,
  PipelineDashboardCard,
  PipelineDashboardLane,
  PipelineDashboardLanePage,
  PipelineDashboardPullRequest,
} from "@/features/pipeline/types";
import { PIPELINE_DASHBOARD_PAGE_SIZE } from "@/features/pipeline/types";
import { encodePipelineDashboardCursor } from "@/features/pipeline/cursor";
import { compareSessionTimestamps } from "@/features/sessions/optimistic";

/** A card from a Realtime row. Postgres leaves an unchanged long title out of the event. */
export type LivePipelineCard = Omit<PipelineDashboardCard, "title"> & { title?: string };

export type PipelineRecoveryChanges = {
  sessions: Map<string, LivePipelineCard | null>;
  insertedSessionIds: Set<string>;
  runs: Map<
    string,
    { runId: string; runStatus: PipelineDashboardCard["latestRunStatus"]; isInsert: boolean }
  >;
  pullRequests: Map<string, PipelineDashboardPullRequest[]>;
};

export type PipelineRunChange = {
  isInsert: boolean;
  runId: string;
  runStatus: PipelineDashboardCard["latestRunStatus"];
  sessionId: string;
};

/** Run and pull request changes seen while a lane page was loading, before its cards were known. */
export type PipelinePageChanges = {
  deletedRunIds: Set<string>;
  pullRequests: Map<string, PipelineDashboardPullRequest[]>;
  /** In arrival order: an update to an older run must not replace the insert of a newer one. */
  runs: PipelineRunChange[];
};

/** Session version at which Realtime removed each card; null for a deleted session. */
type RemovedPipelineCards = ReadonlyMap<string, string | null>;

export type PipelineBoardAction =
  | { lanes: PipelineDashboardLane[]; changes?: PipelineRecoveryChanges; type: "recover" }
  | {
      invalidatedCardIds?: ReadonlySet<string>;
      lanes: PipelineDashboardLane[];
      removedCards?: RemovedPipelineCards;
      type: "reconcile";
    }
  | { card: LivePipelineCard; isInsert: boolean; type: "upsert" }
  | { cardId: string; type: "remove" }
  | { changes?: PipelinePageChanges; page: PipelineDashboardLanePage; type: "append-page" }
  | (PipelineRunChange & { type: "update-run" })
  | {
      pullRequests: PipelineDashboardPullRequest[];
      sessionId: string;
      type: "update-pull-requests";
    };

function attentionRank(card: PipelineDashboardCard) {
  return card.phaseStatus === "awaiting_review" ? 0 : 1;
}

function comparePipelineDashboardCards(left: PipelineDashboardCard, right: PipelineDashboardCard) {
  const rankDifference = attentionRank(left) - attentionRank(right);
  if (rankDifference !== 0) return rankDifference;

  const updatedAtDifference = right.updatedAt.localeCompare(left.updatedAt);
  if (updatedAtDifference !== 0) return updatedAtDifference;

  return right.id.localeCompare(left.id);
}

export function pipelineLaneKey(lane: Pick<PipelineBoardLane, "id" | "pipeline">) {
  return `${lane.pipeline.id}:${lane.id}`;
}

function sortCardIds(cardIds: Iterable<string>, cardsById: Record<string, PipelineDashboardCard>) {
  return Array.from(new Set(cardIds)).sort((leftId, rightId) =>
    comparePipelineDashboardCards(cardsById[leftId]!, cardsById[rightId]!),
  );
}

function samePullRequests(
  left: PipelineDashboardPullRequest[],
  right: PipelineDashboardPullRequest[],
) {
  return (
    left.length === right.length &&
    left.every(
      (pullRequest, index) =>
        pullRequest.id === right[index]?.id &&
        pullRequest.pullRequestNumber === right[index]?.pullRequestNumber &&
        pullRequest.pullRequestUrl === right[index]?.pullRequestUrl,
    )
  );
}

function sameCard(left: PipelineDashboardCard, right: PipelineDashboardCard) {
  return (
    left.createdAt === right.createdAt &&
    left.currentStageId === right.currentStageId &&
    left.id === right.id &&
    left.latestRunId === right.latestRunId &&
    left.latestRunStatus === right.latestRunStatus &&
    left.linearIssueId === right.linearIssueId &&
    left.linearIssueUrl === right.linearIssueUrl &&
    left.number === right.number &&
    left.phaseStatus === right.phaseStatus &&
    left.pipelineId === right.pipelineId &&
    left.rejectionCount === right.rejectionCount &&
    left.title === right.title &&
    left.updatedAt === right.updatedAt &&
    left.workspaceId === right.workspaceId &&
    samePullRequests(left.pullRequests, right.pullRequests)
  );
}

function sameIds(left: string[], right: string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameLaneMetadata(left: PipelineBoardLane, right: PipelineBoardLane) {
  return (
    left.activeCount === right.activeCount &&
    left.cursor === right.cursor &&
    left.description === right.description &&
    left.factoryName === right.factoryName &&
    left.factory?.id === right.factory?.id &&
    left.factory?.name === right.factory?.name &&
    left.id === right.id &&
    left.name === right.name &&
    left.pipeline.id === right.pipeline.id &&
    left.pipeline.isDefault === right.pipeline.isDefault &&
    left.pipeline.name === right.pipeline.name &&
    left.position === right.position &&
    left.slug === right.slug &&
    left.totalCount === right.totalCount
  );
}

function continuationCursor(lane: PipelineBoardLane) {
  return (
    lane.cursor ?? encodePipelineDashboardCursor({ pipelineId: lane.pipeline.id, stageId: lane.id })
  );
}

function removeCardFromLane(lane: PipelineBoardLane, cardId: string): PipelineBoardLane {
  const cardIds = lane.cardIds.filter((candidateId) => candidateId !== cardId);
  const totalCount = Math.max(0, lane.totalCount - 1);
  return {
    ...lane,
    cardIds,
    cursor: totalCount > cardIds.length ? lane.cursor : null,
    totalCount,
  };
}

export function createPipelineBoardState(lanes: PipelineDashboardLane[]): PipelineBoardState {
  const cardsById: Record<string, PipelineDashboardCard> = {};
  const claimedCardIds = new Set<string>();

  const normalizedLanes = lanes.map(({ cards, ...lane }) => {
    const cardIds: string[] = [];
    for (const card of cards) {
      if (
        claimedCardIds.has(card.id) ||
        card.pipelineId !== lane.pipeline.id ||
        card.currentStageId !== lane.id
      ) {
        continue;
      }

      claimedCardIds.add(card.id);
      cardsById[card.id] = card;
      cardIds.push(card.id);
    }

    return { ...lane, cardIds: sortCardIds(cardIds, cardsById) };
  });

  return {
    cardsById,
    lanes: normalizedLanes,
    liveRelatedFields: {},
    offPageCardLaneKeys: {},
    offPageCards: {},
  };
}

/** A route refresh can be read before Realtime rows this board already applied. */
function withNewerLiveCards(
  refreshed: PipelineBoardState,
  current: PipelineBoardState,
  invalidatedCardIds: ReadonlySet<string>,
  removedCards: RemovedPipelineCards,
): PipelineBoardState {
  let board = refreshed;
  for (const [id, card] of Object.entries(refreshed.cardsById)) {
    const removedAt = removedCards.get(id);
    if (
      removedAt === null ||
      (removedAt !== undefined && compareSessionTimestamps(card.updatedAt, removedAt) <= 0)
    ) {
      board = removePipelineCard(board, id);
      continue;
    }
    const live = knownPipelineCard(current, id);
    if (
      !live ||
      invalidatedCardIds.has(id) ||
      compareSessionTimestamps(live.updatedAt, card.updatedAt) <= 0
    )
      continue;
    // Runs and PRs arrive in their own events. Keep the live ones only if such an
    // event arrived; otherwise the snapshot repairs what this board missed.
    const related = current.liveRelatedFields[id];
    const combined = {
      ...live,
      latestRunId: related?.run ? live.latestRunId : card.latestRunId,
      latestRunStatus: related?.run ? live.latestRunStatus : card.latestRunStatus,
      pullRequests: related?.pullRequests ? live.pullRequests : card.pullRequests,
    };
    const next = sameCard(live, combined) ? live : combined;
    const moved = upsertPipelineCard(board, next, false);
    if (moved === board) continue; // The snapshot has no lane for the live stage.
    // The upsert keeps the snapshot's pull requests, so put the combined card back.
    const key = moved.cardsById[id] ? "cardsById" : "offPageCards";
    board = { ...moved, [key]: { ...moved[key], [id]: next } };
  }
  return board;
}

function reconcilePipelineBoard(
  current: PipelineBoardState,
  refreshedLanes: PipelineDashboardLane[],
  invalidatedCardIds: ReadonlySet<string> = new Set(),
  removedCards: RemovedPipelineCards = new Map(),
): PipelineBoardState {
  const refreshed = withNewerLiveCards(
    createPipelineBoardState(refreshedLanes),
    current,
    invalidatedCardIds,
    removedCards,
  );
  const currentByLane = new Map(current.lanes.map((lane) => [pipelineLaneKey(lane), lane]));
  const refreshedCardOwner = new Map(
    refreshed.lanes.flatMap((lane) =>
      lane.cardIds.map((cardId) => [cardId, pipelineLaneKey(lane)] as const),
    ),
  );
  const cardsById: Record<string, PipelineDashboardCard> = {};

  const lanes = refreshed.lanes.map((refreshedLane) => {
    const key = pipelineLaneKey(refreshedLane);
    const currentLane = currentByLane.get(key);
    if (!currentLane) {
      for (const cardId of refreshedLane.cardIds) {
        cardsById[cardId] = refreshed.cardsById[cardId]!;
      }
      return refreshedLane;
    }

    const candidateIds = [
      ...currentLane.cardIds.filter(
        (cardId) =>
          !invalidatedCardIds.has(cardId) &&
          current.cardsById[cardId]?.pipelineId === refreshedLane.pipeline.id &&
          current.cardsById[cardId]?.currentStageId === refreshedLane.id &&
          (!refreshedCardOwner.has(cardId) || refreshedCardOwner.get(cardId) === key),
      ),
      ...refreshedLane.cardIds,
    ];
    let entityChanged = false;
    for (const cardId of new Set(candidateIds)) {
      const currentCard = current.cardsById[cardId];
      const refreshedCard = refreshed.cardsById[cardId];
      const nextCard =
        currentCard && refreshedCard && sameCard(currentCard, refreshedCard)
          ? currentCard
          : (refreshedCard ?? currentCard);
      if (!nextCard) continue;
      cardsById[cardId] = nextCard;
      entityChanged ||= nextCard !== currentCard;
    }

    const nextLane: PipelineBoardLane = {
      ...refreshedLane,
      cardIds: sortCardIds(candidateIds, cardsById),
      cursor:
        currentLane.cardIds.length > PIPELINE_DASHBOARD_PAGE_SIZE
          ? currentLane.cursor
          : refreshedLane.cursor,
    };

    return !entityChanged &&
      sameLaneMetadata(currentLane, nextLane) &&
      sameIds(currentLane.cardIds, nextLane.cardIds)
      ? currentLane
      : nextLane;
  });

  const laneByKey = new Map(lanes.map((lane) => [pipelineLaneKey(lane), lane]));
  const offPageCardLaneKeys = Object.fromEntries(
    Object.entries(current.offPageCardLaneKeys).filter(([cardId, laneKey]) => {
      const lane = laneByKey.get(laneKey);
      return (
        !invalidatedCardIds.has(cardId) &&
        !cardsById[cardId] &&
        !!lane &&
        lane.totalCount > lane.cardIds.length
      );
    }),
  );

  const offPageCards = Object.fromEntries(
    Object.entries(current.offPageCards).filter(([cardId]) => cardId in offPageCardLaneKeys),
  );

  return { cardsById, lanes, liveRelatedFields: {}, offPageCardLaneKeys, offPageCards };
}

/** The last live version of a card, whether or not its lane has room to show it. */
export function knownPipelineCard(
  state: PipelineBoardState,
  cardId: string,
): PipelineDashboardCard | undefined {
  return state.cardsById[cardId] ?? state.offPageCards[cardId];
}

/** Whether a card the board knows, on or off the page, shows this run. */
export function isLatestPipelineRun(state: PipelineBoardState, runId: string): boolean {
  return [state.cardsById, state.offPageCards].some((cards) =>
    Object.values(cards).some((card) => card.latestRunId === runId),
  );
}

function hasTitle(card: LivePipelineCard): card is PipelineDashboardCard {
  return card.title !== undefined;
}

function upsertPipelineCard(
  state: PipelineBoardState,
  card: PipelineDashboardCard,
  isInsert: boolean,
): PipelineBoardState {
  const existingLaneIndex = state.lanes.findIndex((lane) => lane.cardIds.includes(card.id));
  const offPageLaneKey = state.offPageCardLaneKeys[card.id];
  const offPageLaneIndex = offPageLaneKey
    ? state.lanes.findIndex((lane) => pipelineLaneKey(lane) === offPageLaneKey)
    : -1;
  const sourceLaneIndex = existingLaneIndex >= 0 ? existingLaneIndex : offPageLaneIndex;
  const targetLaneIndex = state.lanes.findIndex(
    (lane) => lane.pipeline.id === card.pipelineId && lane.id === card.currentStageId,
  );

  if (targetLaneIndex < 0 || (sourceLaneIndex < 0 && !isInsert)) return state;

  if (sourceLaneIndex < 0) {
    const targetLane = state.lanes[targetLaneIndex]!;
    const hasRoom = targetLane.cardIds.length < PIPELINE_DASHBOARD_PAGE_SIZE;
    const cardsById = hasRoom ? { ...state.cardsById, [card.id]: card } : state.cardsById;
    const offPageCardLaneKeys = hasRoom
      ? state.offPageCardLaneKeys
      : {
          ...state.offPageCardLaneKeys,
          [card.id]: pipelineLaneKey(targetLane),
        };
    const offPageCards = hasRoom ? state.offPageCards : { ...state.offPageCards, [card.id]: card };
    const lanes = state.lanes.map((lane, laneIndex) =>
      laneIndex === targetLaneIndex
        ? {
            ...lane,
            cardIds: hasRoom ? sortCardIds([...lane.cardIds, card.id], cardsById) : lane.cardIds,
            cursor: hasRoom ? lane.cursor : continuationCursor(lane),
            totalCount: lane.totalCount + 1,
          }
        : lane,
    );
    return { ...state, cardsById, lanes, offPageCardLaneKeys, offPageCards };
  }

  const currentCard = knownPipelineCard(state, card.id);
  const nextCard =
    currentCard && card.pullRequests !== currentCard.pullRequests
      ? { ...card, pullRequests: currentCard.pullRequests }
      : card;

  if (sourceLaneIndex === targetLaneIndex && existingLaneIndex < 0) {
    return { ...state, offPageCards: { ...state.offPageCards, [card.id]: nextCard } };
  }

  const targetHasRoom =
    sourceLaneIndex === targetLaneIndex ||
    state.lanes[targetLaneIndex]!.cardIds.length < PIPELINE_DASHBOARD_PAGE_SIZE;
  const cardsById = { ...state.cardsById };
  const offPageCardLaneKeys = { ...state.offPageCardLaneKeys };
  const offPageCards = { ...state.offPageCards };
  delete offPageCardLaneKeys[card.id];
  delete offPageCards[card.id];
  if (targetHasRoom) {
    cardsById[card.id] = nextCard;
  } else {
    delete cardsById[card.id];
    offPageCardLaneKeys[card.id] = pipelineLaneKey(state.lanes[targetLaneIndex]!);
    offPageCards[card.id] = nextCard;
  }
  const lanes = state.lanes.map((lane, laneIndex) => {
    if (laneIndex !== sourceLaneIndex && laneIndex !== targetLaneIndex) return lane;

    if (sourceLaneIndex === targetLaneIndex) {
      return { ...lane, cardIds: sortCardIds(lane.cardIds, cardsById) };
    }

    if (laneIndex === sourceLaneIndex) {
      return removeCardFromLane(lane, card.id);
    }

    return {
      ...lane,
      cardIds: targetHasRoom ? sortCardIds([...lane.cardIds, card.id], cardsById) : lane.cardIds,
      cursor: targetHasRoom ? lane.cursor : continuationCursor(lane),
      totalCount: lane.totalCount + 1,
    };
  });

  return { ...state, cardsById, lanes, offPageCardLaneKeys, offPageCards };
}

function removePipelineCard(state: PipelineBoardState, cardId: string): PipelineBoardState {
  const laneIndex = state.lanes.findIndex((lane) => lane.cardIds.includes(cardId));
  const offPageLaneKey = state.offPageCardLaneKeys[cardId];
  const sourceLaneIndex =
    laneIndex >= 0
      ? laneIndex
      : state.lanes.findIndex((lane) => pipelineLaneKey(lane) === offPageLaneKey);
  if (sourceLaneIndex < 0) return state;

  const cardsById = { ...state.cardsById };
  delete cardsById[cardId];
  const offPageCardLaneKeys = { ...state.offPageCardLaneKeys };
  delete offPageCardLaneKeys[cardId];
  const offPageCards = { ...state.offPageCards };
  delete offPageCards[cardId];
  const lanes = state.lanes.map((lane, index) =>
    index === sourceLaneIndex ? removeCardFromLane(lane, cardId) : lane,
  );
  return { ...state, cardsById, lanes, offPageCardLaneKeys, offPageCards };
}

function appendPipelineBoardLanePage(
  state: PipelineBoardState,
  page: PipelineDashboardLanePage,
  changes?: PipelinePageChanges,
): PipelineBoardState {
  const requestedLaneIndex = state.lanes.findIndex(
    (lane) => lane.id === page.id && lane.pipeline.id === page.pipeline.id,
  );
  if (requestedLaneIndex < 0) return state;

  const idsOwnedByOtherLanes = new Set(
    state.lanes.flatMap((lane, laneIndex) =>
      laneIndex === requestedLaneIndex ? [] : lane.cardIds,
    ),
  );
  const safeCards = page.cards.filter(
    (card) =>
      card.pipelineId === page.pipeline.id &&
      card.currentStageId === page.id &&
      !idsOwnedByOtherLanes.has(card.id),
  );
  const cardsById = { ...state.cardsById };
  const offPageCardLaneKeys = { ...state.offPageCardLaneKeys };
  const offPageCards = { ...state.offPageCards };
  for (const card of safeCards) {
    cardsById[card.id] = card;
    delete offPageCardLaneKeys[card.id];
    delete offPageCards[card.id];
  }

  const lanes = state.lanes.map((lane, laneIndex) =>
    laneIndex === requestedLaneIndex
      ? {
          ...lane,
          cardIds: sortCardIds([...lane.cardIds, ...safeCards.map((card) => card.id)], cardsById),
          cursor: page.cursor,
          totalCount: page.totalCount,
        }
      : lane,
  );

  let next: PipelineBoardState = {
    ...state,
    cardsById,
    lanes,
    offPageCardLaneKeys,
    offPageCards,
  };
  if (!changes) return next;
  const appendedIds = new Set(safeCards.map((card) => card.id));
  for (const run of changes.runs) {
    if (appendedIds.has(run.sessionId)) next = updatePipelineCardRun(next, run);
  }
  for (const id of appendedIds) {
    const pullRequests = changes.pullRequests.get(id);
    if (pullRequests) next = updatePipelineCardPullRequests(next, id, pullRequests);
  }
  return next;
}

/** Whether a page's latest run was deleted while the page loaded; only a new read finds the prior. */
export function pipelinePageLostRun(page: PipelineDashboardLanePage, changes: PipelinePageChanges) {
  return page.cards.some((card) =>
    [
      card.latestRunId,
      ...changes.runs.filter((run) => run.sessionId === card.id).map((run) => run.runId),
    ].some((runId) => runId !== null && changes.deletedRunIds.has(runId)),
  );
}

function updatePipelineCardPullRequests(
  state: PipelineBoardState,
  sessionId: string,
  pullRequests: PipelineDashboardPullRequest[],
): PipelineBoardState {
  const card = knownPipelineCard(state, sessionId);
  if (!card || samePullRequests(card.pullRequests, pullRequests)) return state;

  const laneIndex = state.lanes.findIndex((lane) => lane.cardIds.includes(sessionId));
  const cardsKey = laneIndex >= 0 ? "cardsById" : "offPageCards";
  return {
    ...state,
    [cardsKey]: { ...state[cardsKey], [sessionId]: { ...card, pullRequests } },
    lanes: state.lanes.map((lane, index) => (index === laneIndex ? { ...lane } : lane)),
    liveRelatedFields: {
      ...state.liveRelatedFields,
      [sessionId]: { ...state.liveRelatedFields[sessionId], pullRequests: true },
    },
  };
}

function updatePipelineCardRun(
  state: PipelineBoardState,
  input: PipelineRunChange,
): PipelineBoardState {
  const card = knownPipelineCard(state, input.sessionId);
  if (!card || (!input.isInsert && card.latestRunId !== input.runId)) return state;
  if (card.latestRunId === input.runId && card.latestRunStatus === input.runStatus) return state;

  const cardsKey = state.cardsById[input.sessionId] ? "cardsById" : "offPageCards";
  return {
    ...state,
    [cardsKey]: {
      ...state[cardsKey],
      [input.sessionId]: {
        ...card,
        latestRunId: input.runId,
        latestRunStatus: input.runStatus,
      },
    },
    liveRelatedFields: {
      ...state.liveRelatedFields,
      [input.sessionId]: { ...state.liveRelatedFields[input.sessionId], run: true },
    },
  };
}

/** A bounded snapshot cannot prove the lane/count of a concurrently changed off-page row. */
export function pipelineRecoveryNeedsFollowup(
  lanes: PipelineDashboardLane[],
  changes: PipelineRecoveryChanges,
) {
  const snapshotIds = new Set(lanes.flatMap((lane) => lane.cards.map((card) => card.id)));
  return [...changes.sessions].some(
    ([id, card]) =>
      !snapshotIds.has(id) ||
      (card !== null &&
        !lanes.some(
          (lane) => lane.pipeline.id === card.pipelineId && lane.id === card.currentStageId,
        )),
  );
}

/** Apply the snapshot now, retaining only entities changed while it was in flight. */
function recoverPipelineBoard(
  current: PipelineBoardState,
  lanes: PipelineDashboardLane[],
  changes?: PipelineRecoveryChanges,
): PipelineBoardState {
  let recovered = createPipelineBoardState(lanes);
  if (!changes) return recovered;
  for (const [id, live] of changes.sessions) {
    if (!live) {
      recovered = removePipelineCard(recovered, id);
      continue;
    }
    const fresh = recovered.cardsById[id];
    if (fresh && fresh.updatedAt > live.updatedAt) continue;
    const title = live.title ?? fresh?.title ?? knownPipelineCard(current, id)?.title;
    // Neither the event nor either board names this card; the follow-up snapshot loads it.
    if (title === undefined) continue;
    const target = recovered.lanes.find(
      (lane) => lane.pipeline.id === live.pipelineId && lane.id === live.currentStageId,
    );
    const possiblyCountedOffPage =
      !fresh && !changes.insertedSessionIds.has(id) && Boolean(target?.cursor);
    const next = {
      ...live,
      title,
      latestRunId: fresh ? fresh.latestRunId : live.latestRunId,
      latestRunStatus: fresh ? fresh.latestRunStatus : live.latestRunStatus,
      pullRequests: fresh?.pullRequests ?? live.pullRequests,
    };
    recovered = upsertPipelineCard(recovered, next, true);
    // An absent card in a partial lane may already be included in its server total.
    if (possiblyCountedOffPage && target) {
      recovered = {
        ...recovered,
        lanes: recovered.lanes.map((lane) =>
          pipelineLaneKey(lane) === pipelineLaneKey(target)
            ? { ...lane, totalCount: Math.max(lane.cardIds.length, lane.totalCount - 1) }
            : lane,
        ),
      };
    }
  }
  for (const [sessionId, update] of changes.runs) {
    recovered = updatePipelineCardRun(recovered, { sessionId, ...update });
  }
  for (const [id, pullRequests] of changes.pullRequests) {
    recovered = updatePipelineCardPullRequests(recovered, id, pullRequests);
  }
  return recovered;
}

export function pipelineBoardReducer(
  state: PipelineBoardState,
  action: PipelineBoardAction,
): PipelineBoardState {
  switch (action.type) {
    case "recover":
      return recoverPipelineBoard(state, action.lanes, action.changes);
    case "append-page":
      return appendPipelineBoardLanePage(state, action.page, action.changes);
    case "reconcile":
      return reconcilePipelineBoard(
        state,
        action.lanes,
        action.invalidatedCardIds,
        action.removedCards,
      );
    case "remove":
      return removePipelineCard(state, action.cardId);
    case "update-pull-requests":
      return updatePipelineCardPullRequests(state, action.sessionId, action.pullRequests);
    case "update-run":
      return updatePipelineCardRun(state, action);
    case "upsert": {
      const card = hasTitle(action.card)
        ? action.card
        : { ...action.card, title: knownPipelineCard(state, action.card.id)?.title };
      return hasTitle(card) ? upsertPipelineCard(state, card, action.isInsert) : state;
    }
  }
}
