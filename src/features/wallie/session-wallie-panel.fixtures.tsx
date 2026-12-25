import { act, fireEvent, render } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";

import { normalizeWallieRuns } from "@/features/wallie/data";
import { SessionWalliePanel } from "@/features/wallie/session-wallie-panel";
import type { WallieRun, WallieSessionData } from "@/features/wallie/types";
import type { Database, Tables } from "@/lib/supabase/database.types";

type RunRow = Tables<"agent_runs">;
type Row = Record<string, unknown>;
type ChangeHandler = (payload: { eventType: string; new: Row }) => void;

export const SESSION_ID = "session-1";
export const STAGE = { id: "build", name: "Build" };
const NOW = "2026-07-18T13:30:00.000Z";

/** A database row for run `index`; a higher index is a newer run. */
export function runRow(index: number, overrides: Partial<RunRow> = {}): RunRow {
  return {
    attempt_count: 1,
    branch_name: null,
    cost_provenance: "unavailable",
    created_at: new Date(Date.parse("2026-07-18T12:00:00Z") + index * 1000).toISOString(),
    finished_at: null,
    id: `run-${index}`,
    input_tokens: null,
    last_activity_at: null,
    model_name: "gpt-5.5",
    model_provider: "codex",
    output_tokens: null,
    run_type: "code",
    sandbox_id: null,
    sandbox_provider: null,
    session_id: SESSION_ID,
    stage_id: STAGE.id,
    stage_name: STAGE.name,
    stage_slug: STAGE.id,
    started_at: null,
    status: "success",
    token_provenance: "unavailable",
    total_cost_usd: null,
    triggered_by_member_id: null,
    updated_at: "2026-07-18T12:30:00.000Z",
    usage_finalized_at: null,
    workspace_id: "workspace-1",
    ...overrides,
  } as RunRow;
}

/** The run as the server sends it to the panel. */
export function panelRun(row: RunRow): WallieRun {
  const run = {
    attemptCount: 1,
    branchName: row.branch_name,
    canCancel: false,
    canRetry: false,
    captureAttemptCount: row.attempt_count,
    createdAt: row.created_at,
    failure: null,
    finishedAt: row.finished_at,
    id: row.id,
    isActive: false,
    isTerminal: false,
    lastActivityAt: row.last_activity_at,
    messages: [],
    modelName: row.model_name,
    modelProvider: row.model_provider,
    requestedByMember: null,
    requestedByMemberId: null,
    runType: row.run_type === "project" ? "project" : "code",
    sandboxId: null,
    sandboxProvider: null,
    stageId: row.stage_id,
    stageName: row.stage_name,
    stageSlug: row.stage_slug,
    startedAt: row.started_at,
    status: row.status,
    updatedAt: row.updated_at,
    usage: {
      costProvenance: "unavailable",
      finalized: true,
      inputTokens: null,
      outputTokens: null,
      tokenProvenance: "unavailable",
      totalCostUsd: null,
    },
  } satisfies WallieRun;
  return normalizeWallieRuns([run])[0]!;
}

export function sessionData(
  runs: readonly WallieRun[],
  overrides: Partial<WallieSessionData> = {},
): WallieSessionData {
  return {
    blockingReasons: [],
    canEnqueue: true,
    loadedMessageRunIds: [],
    mode: "code",
    nextRunCursor: null,
    repository: {
      defaultBranch: "main",
      defaultProgrammingLanguage: "TypeScript",
      fullName: "acme/wallie",
      htmlUrl: "https://github.com/acme/wallie",
      id: "repository-1",
      isArchived: false,
      isPrivate: true,
    },
    requiresVercelSandbox: false,
    runs: normalizeWallieRuns(runs),
    stallTimeoutMs: 0,
    vercelSandboxConnection: {
      connected: true,
      lastValidationError: null,
      projectId: null,
      projectName: null,
      status: "connected",
      teamId: null,
    },
    workspaceMembers: [],
    ...overrides,
  };
}

type FakeChannel = {
  handlers: Map<string, ChangeHandler>;
  name: string;
  open: boolean;
  removed: boolean;
  report: ((status: string) => void) | null;
};
export type ReadResult = { data: Row[]; error: { message: string } | null };

/**
 * The browser's Supabase client: channels the test opens and drops, and message reads answered
 * from `tables` with the requested filters, order and limit, capped at 1,000 rows as PostgREST does.
 */
export function fakeRealtimeClient(
  tables: Partial<Record<string, Row[]>> = {},
  answer: (result: ReadResult, table: string) => Promise<ReadResult> = async (result) => result,
) {
  const channels: FakeChannel[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { access_token: "t" } }, error: null }) },
    channel: (name: string) => {
      const channel = {
        handlers: new Map<string, ChangeHandler>(),
        name,
        on: (_event: string, config: { table: string }, handler: ChangeHandler) => {
          channel.handlers.set(config.table, handler);
          return channel;
        },
        open: false,
        removed: false,
        report: null as FakeChannel["report"],
        subscribe: (report: (status: string) => void) => {
          channel.report = report;
          return channel;
        },
      };
      channels.push(channel);
      return channel;
    },
    from: (table: string) => {
      let rows = [...(tables[table] ?? [])];
      const read = () => answer({ data: rows.slice(0, 1000), error: null }, table);
      const query = {
        abortSignal: () => query,
        eq: (column: string, value: unknown) => {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        in: (column: string, values: unknown[]) => {
          rows = rows.filter((row) => values.includes(row[column]));
          return query;
        },
        limit: (count: number) => {
          rows = rows.slice(0, count);
          return query;
        },
        order: (column: string, { ascending = true } = {}) => {
          rows.sort((a, b) => (a[column]! < b[column]! === ascending ? -1 : 1));
          return query;
        },
        select: () => query,
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          read().then(resolve, reject),
      };
      return query;
    },
    realtime: { setAuth: async () => undefined },
    removeChannel: async (channel: FakeChannel) => {
      channel.open = false;
      channel.removed = true;
      return "ok";
    },
  };
  return {
    channels,
    client: client as unknown as SupabaseClient<Database>,
    /** Delivers a database change to every channel that is joined right now. */
    deliver: (table: string, row: Row, eventType = "UPDATE") => {
      for (const channel of channels)
        if (channel.open) channel.handlers.get(table)?.({ eventType, new: row });
    },
    live: () => channels.filter((channel) => !channel.removed),
    /** The server's answer to a join, or a drop of a joined channel. */
    report: (channel: FakeChannel, status: "CHANNEL_ERROR" | "CLOSED" | "SUBSCRIBED") => {
      channel.open = status === "SUBSCRIBED";
      channel.report?.(status);
    },
  };
}

type PanelProps = Partial<Parameters<typeof SessionWalliePanel>[0]> & {
  initialData: WallieSessionData;
};

export function panel({ initialData, ...props }: PanelProps) {
  return (
    <SessionWalliePanel
      initialData={initialData}
      initialNow={NOW}
      presentation={{
        currentStage: { ...STAGE, phaseStatus: "in_progress" },
        stopControl: undefined,
      }}
      session={{ archivedAt: null, id: SESSION_ID, workspaceId: "workspace-1" }}
      workspaceSlug="acme"
      {...props}
    />
  );
}

export const renderPanel = (props: PanelProps) => render(panel(props));

/** Runs timers and everything they start; needs fake timers. */
export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A time `tick` seconds after the page's runs were last read. */
export const updatedAt = (tick: number) =>
  new Date(Date.parse("2026-07-18T13:00:00Z") + tick * 1000).toISOString();

export const card = (runId: string) =>
  document.querySelector<HTMLElement>(`[data-run-id="${runId}"]`)!;

/** Opens a run's details unless they are open; an earlier run keeps its actions there. */
export function open(runId: string) {
  const toggle = card(runId).querySelector("button[aria-expanded=false]");
  if (toggle) fireEvent.click(toggle);
}

/** The numbers of the open run's Wallie notes, as "note 3". */
export const notes = () =>
  [...document.querySelectorAll('[aria-label="Wallie notes"] > li')].map(
    (item) => item.textContent?.match(/note \d+/)?.[0],
  );

/** Answers every channel that is still joining, then lets the batched reads run. */
export async function joinAll(realtime: ReturnType<typeof fakeRealtimeClient>) {
  await act(async () => {
    for (const channel of realtime.live())
      if (channel.report && !channel.open) realtime.report(channel, "SUBSCRIBED");
  });
  await advance(250);
}

/** Answers each run history read with the runs the server has at that moment. */
export function serveRuns(rows: () => RunRow[]) {
  vi.stubGlobal("fetch", async () =>
    Response.json({ nextCursor: null, runs: rows().map(panelRun) }),
  );
}

export const note = (runId: string, index: number) => ({
  agent_run_id: runId,
  created_at: updatedAt(index),
  id: `${runId}-note-${index}`,
  kind: "worker_progress",
  message_md: `note ${index}`,
});
