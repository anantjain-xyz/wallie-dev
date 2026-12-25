// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";
import type { PipelineDashboardCard, PipelineDashboardData } from "@/features/pipeline/types";

const mocked = vi.hoisted(() => ({
  router: { refresh: vi.fn(), replace: vi.fn() },
  createSupabaseBrowserClient: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => mocked.router,
  useSearchParams: () => null,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: mocked.createSupabaseBrowserClient,
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    _client: unknown,
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => undefined;
  },
}));

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const PIPELINE_ID = "10000000-0000-4000-8000-000000000001";
const STAGES = ["Plan", "Build", "Ship"].map((name, index) => ({
  id: `20000000-0000-4000-8000-00000000000${index}`,
  name,
}));

type Session = { number: number; stage: number; revision: number };
type Change = { type: "insert" | "move" | "edit" | "archive"; pick: number; stage: number };
type Payload = { eventType: string; new: unknown };

/** The sessions table: applies changes, answers board snapshots and describes each change. */
function sessionsTable(count: number) {
  const rows = new Map<number, Session>();
  let clock = 0;
  const add = (stage: number) => {
    const number = clock++ + 1;
    rows.set(number, { number, stage, revision: 0 });
    return rows.get(number)!;
  };
  for (let index = 0; index < count; index++) add(index % STAGES.length);
  const card = ({ number, stage, revision }: Session): PipelineDashboardCard => {
    const at = new Date(Date.UTC(2026, 6, 17) + (number * 100 + revision) * 1_000).toISOString();
    return {
      createdAt: at,
      currentStageId: STAGES[stage]!.id,
      id: `40000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
      latestRunId: null,
      latestRunStatus: null,
      linearIssueId: null,
      linearIssueUrl: null,
      number,
      phaseStatus: "in_progress",
      pipelineId: PIPELINE_ID,
      pullRequests: [],
      rejectionCount: 0,
      title: `Session ${number} r${revision}`,
      updatedAt: at,
      workspaceId: WORKSPACE_ID,
    };
  };
  return {
    snapshot(): PipelineDashboardData {
      const cards = [...rows.values()].map(card);
      return {
        hasAnySession: true,
        lanes: STAGES.map(({ id, name }, index) => {
          const own = cards.filter((item) => item.currentStageId === id);
          return {
            cards: own,
            cursor: null,
            description: "",
            id,
            name,
            pipeline: { id: PIPELINE_ID, isDefault: true, name: "Default" },
            position: index + 1,
            slug: name.toLowerCase(),
            totalCount: own.length,
          };
        }),
        onboarding: null,
        workspace: { id: WORKSPACE_ID, name: "Wallie", slug: "wallie" },
      };
    },
    /** What the board must show: the lane and current title of every open session. */
    expected: () =>
      [...rows.values()].map((row) => `${STAGES[row.stage]!.name}: ${card(row).title}`).sort(),
    apply({ type, pick, stage }: Change): Payload | null {
      const row = type === "insert" ? add(stage) : [...rows.values()][pick % rows.size];
      if (!row) return null;
      if (type !== "insert") row.revision += 1;
      if (type === "move") row.stage = stage;
      if (type === "archive") rows.delete(row.number);
      const next = card(row);
      return {
        eventType: type === "insert" ? "INSERT" : "UPDATE",
        new: {
          archived_at: type === "archive" ? next.updatedAt : null,
          created_at: next.createdAt,
          current_stage_id: next.currentStageId,
          id: next.id,
          linear_issue_id: null,
          linear_issue_url: null,
          number: next.number,
          phase_status: next.phaseStatus,
          pipeline_id: next.pipelineId,
          rejection_count: 0,
          title: next.title,
          updated_at: next.updatedAt,
          workspace_id: next.workspaceId,
        },
      };
    },
  };
}

function shownBoard(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-pipeline-lane]")]
    .flatMap((lane) => {
      const stage = STAGES.find(({ id }) => lane.dataset.pipelineLane?.endsWith(id));
      return [...lane.querySelectorAll("[data-session-id]")].map(
        (card) => `${stage?.name}: ${card.textContent?.match(/Session \d+ r\d+/)?.[0]}`,
      );
    })
    .sort();
}

describe("pipeline board recovery", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Fix: d5ba6e1f (#559)
  it("shows the stored sessions once the first join and all traffic settle, whichever changes came before the join", async () => {
    const change = fc.record({
      type: fc.constantFrom("insert", "move", "edit", "archive"),
      pick: fc.nat(9),
      stage: fc.nat(STAGES.length - 1),
      waitMs: fc.constantFrom(0, 50, 250, 900),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(change, { maxLength: 4 }),
        fc.array(change, { maxLength: 4 }),
        fc.constantFrom(0, 100, 700),
        async (count, beforeJoin, afterJoin, latencyMs) => {
          const table = sessionsTable(count);
          const channel = {
            sessions: undefined as ((payload: Payload) => void) | undefined,
            join: undefined as ((status: string) => void) | undefined,
            on(_event: string, filter: { table: string }, handler: (payload: Payload) => void) {
              if (filter.table === "sessions") channel.sessions = handler;
              return channel;
            },
            subscribe(onStatus: (status: string) => void) {
              channel.join = onStatus;
              return channel;
            },
          };
          mocked.createSupabaseBrowserClient.mockReturnValue({ channel: () => channel });
          vi.stubGlobal("fetch", async () => {
            const { lanes, hasAnySession, onboarding } = table.snapshot();
            const body = JSON.stringify({ lanes, hasAnySession, onboarding });
            await new Promise((resolve) => setTimeout(resolve, latencyMs));
            return new Response(body, { status: 200 });
          });
          const wait = (ms: number) =>
            act(async () => {
              await vi.advanceTimersByTimeAsync(ms);
            });
          const view = render(<PipelinePageClient initialData={table.snapshot()} />, {
            wrapper: OverlayProvider,
          });
          try {
            await act(async () => {
              await vi.dynamicImportSettled();
            });
            for (const { waitMs, ...item } of beforeJoin) {
              table.apply(item); // Nobody hears it: the channel has not joined.
              await wait(waitMs);
            }
            await act(async () => channel.join!("SUBSCRIBED"));
            for (const { waitMs, ...item } of afterJoin) {
              const payload = table.apply(item);
              if (payload) await act(async () => channel.sessions!(payload));
              await wait(waitMs);
            }
            await wait(5_000);
            expect(shownBoard(view.container)).toEqual(table.expected());
          } finally {
            view.unmount();
            vi.clearAllTimers();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
