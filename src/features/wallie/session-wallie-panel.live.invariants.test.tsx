// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/wallie/run-transcript-live", () => ({ SessionRunTranscript: () => null }));

import { Constants, type Enums } from "@/lib/supabase/database.types";

import {
  advance,
  card,
  fakeRealtimeClient,
  joinAll,
  note,
  notes,
  open,
  panelRun,
  renderPanel,
  runRow,
  serveRuns,
  sessionData,
  updatedAt,
} from "./session-wallie-panel.fixtures";

type Status = Enums<"agent_run_status">;
const STATUSES = Constants.public.Enums.agent_run_status;
const FINISHED = ["success", "error", "canceled"] as const satisfies readonly Status[];
/** The words a run card shows for each status. */
const LABELS: Record<Status, string> = {
  canceled: "Canceled",
  error: "Failed",
  queued: "Queued",
  running: "Working",
  started: "Starting",
  success: "Completed",
};
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-07-18T13:30:00Z") });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const statusOf = (runId: string) => card(runId).querySelector("[data-status]")!.textContent;

describe("SessionWalliePanel live updates", () => {
  // Fix: 62d73b2b (#140)
  it("keeps every channel joined, and its messages arriving, through any updates to the runs shown", async () => {
    const change = fc.oneof(
      fc.record({ kind: fc.constant("current"), status: fc.constantFrom(...STATUSES) }),
      fc.record({ kind: fc.constant("earlier"), status: fc.constantFrom(...FINISHED) }),
      fc.record({ kind: fc.constant("other stage"), status: fc.constantFrom(...FINISHED) }),
      fc.record({ kind: fc.constantFrom("message", "earlier message"), status: fc.constant(null) }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(change, { maxLength: 8, minLength: 1 }),
        fc.boolean(),
        async (changes, showCurrent) => {
          cleanup();
          const rows = [runRow(1, { status: "error" }), runRow(2, { status: "running" })];
          serveRuns(() => rows);
          const realtime = fakeRealtimeClient();
          renderPanel({
            initialData: sessionData(rows.map(panelRun)),
            supabase: realtime.client,
          });
          open("run-1");
          await advance(600);
          await joinAll(realtime);
          const joined = realtime.live().map((channel) => channel.name);
          expect(joined).toHaveLength(3);

          // End on a message, so each run's channel must still be there to deliver it.
          const all = [...changes, { kind: "message" }, { kind: "earlier message" }];
          const expected: Record<string, string[]> = { "run-1": [], "run-2": [] };
          for (const [tick, entry] of all.entries())
            await act(async () => {
              if ("status" in entry && entry.status)
                realtime.deliver("agent_runs", {
                  ...runRow(
                    entry.kind === "current" ? 2 : entry.kind === "earlier" ? 1 : 0,
                    entry.kind === "other stage" ? { stage_id: "plan" } : {},
                  ),
                  status: entry.status,
                  updated_at: updatedAt(tick),
                });
              else {
                const runId = entry.kind === "message" ? "run-2" : "run-1";
                expected[runId]!.push(`note ${tick}`);
                for (const channel of realtime.live())
                  if (channel.open && channel.name.endsWith(`:${runId}`))
                    channel.handlers.get("agent_run_messages")?.({
                      eventType: "INSERT",
                      new: note(runId, tick),
                    });
              }
            });

          expect(realtime.channels.map((channel) => channel.name)).toEqual(joined);
          expect(realtime.live()).toHaveLength(3);
          expect(notes()).toEqual(expected["run-1"]);
          if (!showCurrent) return;
          open("run-2");
          expect(notes()).toEqual(expected["run-2"]);
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: df2bc30a (#272)
  it("uses one channel for the session, one for the current run and one for an open earlier run, however many runs there are", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...STATUSES), { maxLength: 25, size: "max" }),
        fc.option(fc.nat(24)),
        async (statuses, opened) => {
          cleanup();
          const rows = statuses.map((status, index) => runRow(index, { status }));
          serveRuns(() => rows);
          const realtime = fakeRealtimeClient();
          renderPanel({ initialData: sessionData(rows.map(panelRun)), supabase: realtime.client });
          const current = document.querySelector<HTMLElement>("[data-wallie-summary]")?.dataset;
          const run = opened === null || !rows[opened] ? null : `run-${opened}`;
          if (run) open(run);
          await advance(600);
          await joinAll(realtime);
          const earlierIsOpen = run !== null && run !== current?.runId;
          expect(realtime.live()).toHaveLength(
            1 + Number(Boolean(current)) + Number(earlierIsOpen),
          );
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: df2bc30a (#272)
  it("shows the server's run once joined, whenever it changed around the snapshot, joins and drops", async () => {
    const step = fc.oneof(
      fc.record({ act: fc.constant("change"), status: fc.constantFrom(...STATUSES) }),
      fc.record({ act: fc.constantFrom("join", "drop", "close", "wait") }),
    );
    await fc.assert(
      fc.asyncProperty(
        // The change that no joined channel delivers is always there.
        fc.tuple(fc.constantFrom(...STATUSES), fc.constantFrom(...STATUSES)),
        fc.array(step, { maxLength: 8 }),
        async ([atSnapshot, beforeJoin], steps) => {
          cleanup();
          let server = runRow(1, { status: atSnapshot, updated_at: updatedAt(0) });
          const snapshot = sessionData([panelRun(server)]);
          const realtime = fakeRealtimeClient();
          serveRuns(() => [server]);
          let tick = 0;
          const change = (status: Status) => {
            server = { ...server, status, updated_at: updatedAt((tick += 1)) };
            realtime.deliver("agent_runs", server);
          };
          const runs = () => realtime.live().find((channel) => channel.handlers.has("agent_runs"));

          change(beforeJoin);
          renderPanel({ initialData: snapshot, supabase: realtime.client });
          await advance(600);
          for (const entry of steps) {
            if ("status" in entry) await act(async () => change(entry.status));
            else if (entry.act === "wait") await advance(1_500);
            else if (entry.act === "join") await joinAll(realtime);
            else if (runs()?.open)
              await act(async () =>
                realtime.report(runs()!, entry.act === "drop" ? "CHANNEL_ERROR" : "CLOSED"),
              );
          }
          await joinAll(realtime);
          // A dropped channel is replaced after a back-off, then joins like the first one.
          for (let wait = 0; wait < 60 && !runs()?.open; wait += 1) {
            await advance(1_000);
            await joinAll(realtime);
          }
          expect(runs()?.open).toBe(true);
          expect(statusOf("run-1")).toBe(LABELS[server.status]);
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 8a4493ab (#426)
  it("shows neither the data nor the failure of a run history read that a reconnect superseded", async () => {
    const answer = fc.record({
      failure: fc.option(fc.constantFrom("network", "server"), { freq: 1 }),
      status: fc.constantFrom(...STATUSES),
      tick: fc.integer({ max: 50, min: 1 }),
    });
    const reads = fc.array(answer, { maxLength: 4, minLength: 2 }).chain((answers) =>
      fc.record({
        answers: fc.constant(answers),
        order: fc.shuffledSubarray([...answers.keys()], { minLength: answers.length }),
      }),
    );
    let online = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    await fc.assert(
      fc.asyncProperty(reads, async ({ answers, order }) => {
        cleanup();
        const initial = runRow(1, { status: "success", updated_at: updatedAt(0) });
        const pending: { reject: (error: Error) => void; resolve: (value: Response) => void }[] =
          [];
        vi.stubGlobal(
          "fetch",
          () => new Promise((resolve, reject) => pending.push({ reject, resolve })),
        );
        const realtime = fakeRealtimeClient();
        renderPanel({
          initialData: sessionData([panelRun(initial)]),
          supabase: realtime.client,
        });
        await advance(600);
        await joinAll(realtime);
        for (let read = 1; read < answers.length; read += 1) {
          for (online of [false, true])
            await act(async () => window.dispatchEvent(new Event(online ? "online" : "offline")));
          await advance(250);
          await joinAll(realtime);
        }
        expect(pending).toHaveLength(answers.length);

        const latest = answers.length - 1;
        let settled = false;
        const check = () => {
          const { failure, status } = answers[latest]!;
          expect({
            failed: screen.queryByText(/^Could not refresh progress/) !== null,
            status: statusOf("run-1"),
          }).toEqual({
            failed: settled && failure !== null,
            status: settled && failure === null ? LABELS[status] : LABELS[initial.status],
          });
        };
        check();
        for (const read of order) {
          const { failure, status, tick } = answers[read]!;
          const row = { ...initial, status, updated_at: updatedAt(tick) };
          await act(async () => {
            if (failure === "network") pending[read]!.reject(new TypeError("Failed to fetch"));
            else
              pending[read]!.resolve(
                failure
                  ? Response.json({ error: "Unavailable" }, { status: 503 })
                  : Response.json({ nextCursor: null, runs: [panelRun(row)] }),
              );
          });
          settled ||= read === latest;
          check();
        }
      }),
      { numRuns: 25 },
    );
  });

  // Fix: 8a4493ab (#426)
  it("applies the runs of a pending run history read unless the page was hidden before it settled", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...STATUSES),
        fc.constantFrom(...STATUSES),
        fc.nat(2),
        async (atSnapshot, answered, hides) => {
          cleanup();
          const initial = runRow(1, { status: atSnapshot, updated_at: updatedAt(0) });
          let settle: ((response: Response) => void) | undefined;
          vi.stubGlobal("fetch", () => new Promise((resolve) => (settle = resolve)));
          const realtime = fakeRealtimeClient();
          renderPanel({
            initialData: sessionData([panelRun(initial)]),
            supabase: realtime.client,
          });
          await advance(600);
          await joinAll(realtime);
          for (let hide = 0; hide < hides; hide += 1)
            await act(async () => window.dispatchEvent(new Event("pagehide")));
          const row = { ...initial, status: answered, updated_at: updatedAt(1) };
          await act(async () =>
            settle!(Response.json({ nextCursor: null, runs: [panelRun(row)] })),
          );
          expect(statusOf("run-1")).toBe(LABELS[hides ? atSnapshot : answered]);
        },
      ),
      { numRuns: 25 },
    );
  });
});
