// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/wallie/run-transcript-live", () => ({ SessionRunTranscript: () => null }));

import {
  advance,
  card,
  fakeRealtimeClient,
  joinAll,
  note,
  notes,
  open,
  panel,
  panelRun,
  renderPanel,
  runRow,
  serveRuns,
  sessionData,
  updatedAt,
  type ReadResult,
} from "./session-wallie-panel.fixtures";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-07-18T13:30:00Z") });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SessionWalliePanel messages", () => {
  // Fix: eba7625e (#430)
  it.each(["the page was hidden", "another session was opened in between"])(
    "discards every message read that started before %s",
    async (reason) => {
      const reads = fc.array(fc.boolean(), { maxLength: 4, minLength: 2 }).chain((failures) =>
        fc.record({
          failures: fc.constant(failures),
          order: fc.shuffledSubarray([...failures.keys()], { minLength: failures.length }),
        }),
      );
      await fc.assert(
        fc.asyncProperty(reads, async ({ failures, order }) => {
          cleanup();
          const row = runRow(1, { status: "running" });
          serveRuns(() => [row]);
          const pending: ((result: ReadResult) => void)[] = [];
          const realtime = fakeRealtimeClient({}, (result, table) =>
            table === "agent_run_messages"
              ? new Promise((resolve) => pending.push(resolve))
              : Promise.resolve(result),
          );
          const props = {
            initialData: sessionData([panelRun(row)]),
            supabase: realtime.client,
          };
          const view = renderPanel(props);
          open("run-1");
          await advance(600);
          await joinAll(realtime);
          const firstCurrentRead = { value: 0 };
          const shown = () => ({
            failed: screen.queryByText(/^Couldn’t load this run’s messages/) !== null,
            notes: notes(),
          });
          for (let visit = 1; visit < failures.length; visit += 1) {
            firstCurrentRead.value = pending.length;
            if (reason === "the page was hidden") {
              await act(async () => window.dispatchEvent(new Event("pagehide")));
              expect(shown()).toEqual({ failed: false, notes: [] });
              const messages = realtime.live().find(({ handlers }) => !handlers.has("agent_runs"))!;
              await act(async () => realtime.report(messages, "SUBSCRIBED"));
              await advance(250);
            } else {
              view.rerender(
                panel({
                  initialData: sessionData([]),
                  session: { archivedAt: null, id: "session-2", workspaceId: "workspace-1" },
                  supabase: realtime.client,
                }),
              );
              view.rerender(panel(props));
              open("run-1");
              await advance(0);
            }
          }
          const settled: number[] = [];
          for (const read of order.filter((index) => pending[index])) {
            await act(async () =>
              pending[read]!(
                failures[read]
                  ? { data: [], error: { message: "Unavailable" } }
                  : { data: [note("run-1", read)], error: null },
              ),
            );
            settled.push(read);
            const current = settled.filter((index) => index >= firstCurrentRead.value);
            expect(shown()).toEqual({
              failed: current.some((index) => failures[index]),
              notes: current.filter((index) => !failures[index]).map((index) => `note ${index}`),
            });
          }
          // Every visit started a read of its own.
          expect(settled).toHaveLength(failures.length);
        }),
        { numRuns: 20 },
      );
    },
  );

  // Fix: 8fba9299 (#283)
  it("shows an open earlier run's newest 100 Wallie notes in order, and the current run's newest update, for any number of rows", async () => {
    const count = fc.oneof(
      fc.integer({ max: 5, min: 0 }),
      fc.integer({ max: 110, min: 90 }),
      fc.integer({ max: 1_500, min: 1_001 }),
    );
    await fc.assert(
      fc.asyncProperty(count, count, async (noteCount, eventCount) => {
        cleanup();
        const rows = [runRow(1, { status: "error" }), runRow(2, { status: "running" })];
        const realtime = fakeRealtimeClient({
          agent_run_events: Array.from({ length: eventCount }, (_, index) => ({
            agent_run_id: "run-2",
            attempt_count: 1,
            created_at: updatedAt(index),
            kind: "text",
            payload: { text: `update ${index}` },
            schema_version: 1,
            sequence: index + 1,
          })),
          agent_run_messages: Array.from({ length: noteCount }, (_, index) => note("run-1", index)),
        });
        renderPanel({ initialData: sessionData(rows.map(panelRun)), supabase: realtime.client });
        open("run-1");
        await advance(0);

        const all = Array.from({ length: noteCount }, (_, index) => `note ${index}`);
        expect(notes()).toEqual(all.slice(-100));
        expect(card("run-2").textContent?.match(/update \d+/)?.[0]).toBe(
          eventCount ? `update ${eventCount - 1}` : undefined,
        );
      }),
      // The row cap only shows past 1,000 rows, for either kind of row.
      {
        examples: [
          [1_200, 3],
          [3, 1_200],
        ],
        numRuns: 10,
      },
    );
  });
});
