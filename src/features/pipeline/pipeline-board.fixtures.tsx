import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { encodePipelineDashboardCursor } from "@/features/pipeline/cursor";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";
import type {
  PipelineDashboardCard,
  PipelineDashboardData,
  PipelineDashboardLane,
} from "@/features/pipeline/types";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

// Tests that open a board mock next/navigation, @/lib/supabase/browser and
// @/lib/supabase/realtime-subscription; everything behind those edges is real.
export const WORKSPACE = { id: "workspace-a", name: "Wallie", slug: "wallie" };
export const FACTORY_ID = "factory-1";
export const START = Date.UTC(2026, 6, 17);

export type Table = "agent_runs" | "session_pull_requests" | "sessions";
export type Payload = { eventType: "DELETE" | "INSERT" | "UPDATE"; new: object; old?: object };
export type Stage = { id: string; isDefault: boolean; pipelineId: string };
export type Session = PipelineDashboardCard & { archived: boolean };

export const stageKey = (stage: Stage) => `${stage.pipelineId}:${stage.id}`;
export const stagesOf = (count: number, pipelineId = "pipeline-a"): Stage[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${pipelineId}-stage-${index}`,
    isDefault: pipelineId === "pipeline-a",
    pipelineId,
  }));

export function newCard(
  number: number,
  stage: Stage,
  overrides: Partial<PipelineDashboardCard> = {},
): PipelineDashboardCard {
  return {
    createdAt: new Date(START).toISOString(),
    currentStageId: stage.id,
    id: `session-${number}`,
    latestRunId: null,
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number,
    phaseStatus: "in_progress",
    pipelineId: stage.pipelineId,
    pullRequests: [],
    rejectionCount: 0,
    title: `Title ${number}`,
    updatedAt: new Date(START + number * 1_000).toISOString(),
    workspaceId: WORKSPACE.id,
    ...overrides,
  };
}

export function laneOf(
  stage: Stage,
  cards: PipelineDashboardCard[],
  overrides: Partial<PipelineDashboardLane> = {},
): PipelineDashboardLane {
  return {
    cards,
    cursor: null,
    description: "",
    id: stage.id,
    name: stage.id,
    pipeline: { id: stage.pipelineId, isDefault: stage.isDefault, name: stage.pipelineId },
    position: 1,
    slug: stage.id,
    totalCount: cards.length,
    ...overrides,
  };
}

export const boardData = (
  lanes: PipelineDashboardLane[],
  overrides: Partial<PipelineDashboardData> = {},
): PipelineDashboardData => ({
  hasAnySession: lanes.some((lane) => lane.totalCount > 0),
  lanes,
  onboarding: null,
  workspace: WORKSPACE,
  ...overrides,
});

export const sessionRow = (card: PipelineDashboardCard, archived = false) => ({
  archived_at: archived ? new Date(START).toISOString() : null,
  created_at: card.createdAt,
  current_stage_id: card.currentStageId,
  factory_id: FACTORY_ID,
  id: card.id,
  linear_issue_id: card.linearIssueId,
  linear_issue_url: card.linearIssueUrl,
  number: card.number,
  phase_status: card.phaseStatus,
  pipeline_id: card.pipelineId,
  rejection_count: card.rejectionCount,
  title: card.title,
  updated_at: card.updatedAt,
  workspace_id: card.workspaceId,
});

/** The database behind a board: it pages lanes and reports each change as a realtime event. */
export class Database {
  readonly sessions = new Map<string, Session>();
  private clock = 0;

  constructor(
    readonly stages: Stage[],
    readonly pageSize: number,
    counts: number[],
  ) {
    counts.forEach((count, stage) => {
      for (let index = 0; index < count; index++) this.insert(stages[stage]!);
    });
  }

  private save(session: Session, eventType: "INSERT" | "UPDATE") {
    this.clock += 1;
    const saved = { ...session, updatedAt: new Date(START + this.clock * 1_000).toISOString() };
    this.sessions.set(saved.id, saved);
    return { eventType, new: sessionRow(saved, saved.archived) };
  }

  insert(stage: Stage) {
    return this.save({ ...newCard(this.clock + 1, stage), archived: false }, "INSERT");
  }

  update(id: string, change: Partial<Session>) {
    return this.save({ ...this.sessions.get(id)!, ...change }, "UPDATE");
  }

  delete(id: string): Payload {
    this.sessions.delete(id);
    return { eventType: "DELETE", new: {}, old: { id } };
  }

  /** Unarchived sessions of a stage in board order. */
  cardsIn(stage: Stage): PipelineDashboardCard[] {
    return [...this.sessions.values()]
      .filter((session) => !session.archived && session.currentStageId === stage.id)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  lane(stage: Stage, seenIds: string[] = []): PipelineDashboardLane {
    const cards = this.cardsIn(stage);
    const unseen = cards.filter((card) => !seenIds.includes(card.id));
    return laneOf(stage, unseen.slice(0, this.pageSize), {
      cursor:
        unseen.length > this.pageSize
          ? encodePipelineDashboardCursor({ pipelineId: stage.pipelineId, stageId: stage.id })
          : null,
      totalCount: cards.length,
    });
  }

  snapshot() {
    return boardData(
      this.stages.map((stage) => this.lane(stage)),
      { hasAnySession: this.sessions.size > 0 },
    );
  }

  /** The pipeline-dashboard endpoint, answering with the state at the time of the request. */
  readonly respond = (_url: string, body: { seenIds: string[]; stageId: string } | null) =>
    body
      ? { lane: this.lane(this.stages.find(({ id }) => id === body.stageId)!, body.seenIds) }
      : this.snapshot();

  /** What a board that knows everything shows: each stage's session count. */
  counts() {
    return Object.fromEntries(
      this.stages.map((stage) => [stageKey(stage), this.cardsIn(stage).length]),
    );
  }
}

export type Request = { answer: (status?: number) => void; url: string };
export type Lookup = { fail: () => void; resolve: (rows: object[]) => void; sessionId: string };

/** Mounts the board with a fetch that stays pending until answered and a live channel. */
export async function openBoard(
  data: PipelineDashboardData,
  respond: Database["respond"] = () => data,
) {
  const handlers = new Map<Table, (payload: Payload) => void>();
  const pending: Request[] = [];
  const lookups: Lookup[] = [];
  let onStatus: (status: string) => void = () => {};
  const channel = {
    on: (_type: string, filter: { table: Table }, handler: (payload: Payload) => void) => {
      handlers.set(filter.table, handler);
      return channel;
    },
    subscribe: (listener: typeof onStatus) => {
      onStatus = listener;
    },
  };
  const client = {
    channel: () => channel,
    from: () => {
      let sessionId = "";
      const query = {
        eq: (column: string, value: string) => {
          if (column === "session_id") sessionId = value;
          return query;
        },
        not: () => query,
        order: () =>
          new Promise((resolve) => {
            lookups.push({
              fail: () => resolve({ data: null, error: new Error("lookup failed") }),
              resolve: (rows) => resolve({ data: rows, error: null }),
              sessionId,
            });
          }),
        select: () => query,
      };
      return query;
    },
  };
  vi.mocked(createSupabaseBrowserClient).mockReturnValue(
    client as unknown as ReturnType<typeof createSupabaseBrowserClient>,
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      const answer = JSON.stringify(respond(url, body));
      return new Promise<Response>((resolve, reject) => {
        const request = {
          answer: (status = 200) => {
            pending.splice(pending.indexOf(request), 1);
            resolve(new Response(answer, { status }));
          },
          url,
        };
        pending.push(request);
        init.signal?.addEventListener("abort", () => {
          if (pending.includes(request)) pending.splice(pending.indexOf(request), 1);
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }),
  );
  const page = (next: PipelineDashboardData) => (
    <OverlayProvider>
      <PipelinePageClient initialData={next} />
    </OverlayProvider>
  );
  const view = render(page(data));
  const board = {
    answer: (index = 0, status?: number) => act(async () => pending[index]?.answer(status)),
    async close() {
      view.unmount();
      cleanup();
      await vi.advanceTimersByTimeAsync(60_000);
      vi.clearAllTimers();
    },
    emit: (table: Table, payload: Payload) => act(async () => handlers.get(table)!(payload)),
    lookups,
    pending,
    reopen: (next: PipelineDashboardData) => act(async () => view.rerender(page(next))),
    /** Runs timers and answers requests until the board has nothing left to read. */
    async settle() {
      for (let quiet = 0, round = 0; quiet < 2 && round < 20; round++) {
        await board.wait(1_100);
        quiet = pending.length === 0 ? quiet + 1 : 0;
        while (pending.length > 0) await board.answer();
      }
    },
    status: (status: string) => act(async () => onStatus(status)),
    wait: (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))),
  };
  await act(async () => vi.dynamicImportSettled());
  await board.status("SUBSCRIBED");
  await board.wait(200);
  while (pending.length > 0) await board.answer();
  return board;
}

export const cardElements = (root: ParentNode = document) => [
  ...root.querySelectorAll<HTMLElement>("[data-session-id]"),
];
export const cardElement = (id: string) =>
  document.querySelector<HTMLElement>(`[data-session-id="${id}"]`)!;
export const stageTabs = () => [
  ...document.querySelectorAll<HTMLElement>("[data-pipeline-stage-tab]"),
];
export const selectedStage = () =>
  stageTabs().find((tab) => tab.getAttribute("aria-selected") === "true")?.dataset.pipelineStageTab;

/** The session count shown for each stage; an empty board shows its empty state instead. */
export function shownCounts(stages: Stage[]) {
  const shown = new Map(
    stageTabs().map((tab) => [
      tab.dataset.pipelineStageTab!,
      Number(tab.getAttribute("aria-label")!.match(/, (\d+) (?:matching )?sessions?/)![1]),
    ]),
  );
  return Object.fromEntries(
    stages.map((stage) => [stageKey(stage), shown.size === 0 ? 0 : shown.get(stageKey(stage))]),
  );
}

/** Each card shown, with the lane it is in and its title. */
export const shownCards = () =>
  cardElements().map((element) => ({
    id: element.dataset.sessionId!,
    lane: element.closest<HTMLElement>("[data-pipeline-lane]")!.dataset.pipelineLane!,
    title: element.querySelector("h3")!.textContent!,
  }));

export const databaseCards = (database: Database) =>
  database.stages.flatMap((stage) =>
    database.cardsIn(stage).map(({ id, title }) => ({ id, lane: stageKey(stage), title })),
  );

export const CHANGES = ["insert", "edit", "move", "archive", "restore", "delete"] as const;
export type ChangeKind = (typeof CHANGES)[number];
export type Change = { kind: ChangeKind; offPage: boolean; pick: number; stage: number };

/** Applies a change to a session, preferring one the board has not loaded, or returns null. */
export function applyChange(
  database: Database,
  { kind, offPage, pick, stage }: Change,
): Payload | null {
  const target = database.stages[stage % database.stages.length]!;
  if (kind === "insert") return database.insert(target);
  const shown = new Set(cardElements().map((element) => element.dataset.sessionId));
  const candidates = [...database.sessions.values()].filter(
    (session) =>
      session.archived === (kind === "restore") &&
      (kind !== "move" || session.currentStageId !== target.id),
  );
  const preferred = candidates.filter((session) => shown.has(session.id) !== offPage);
  const pool = preferred.length > 0 ? preferred : candidates;
  const session = pool[pick % pool.length];
  if (!session) return null;
  if (kind === "delete") return database.delete(session.id);
  if (kind === "archive") return database.update(session.id, { archived: true });
  if (kind === "restore") return database.update(session.id, { archived: false });
  if (kind === "edit") return database.update(session.id, { title: `${session.title} edited` });
  return database.update(session.id, {
    currentStageId: target.id,
    pipelineId: target.pipelineId,
  });
}

export const changeOf = (
  kinds: readonly ChangeKind[],
  offPage: fc.Arbitrary<boolean> = fc.boolean(),
) =>
  fc.record({
    kind: fc.constantFrom(...kinds),
    offPage,
    pick: fc.nat({ max: 50 }),
    stage: fc.nat({ max: 5 }),
  });
