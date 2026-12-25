// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { comparePinned, compareRecent, type SidebarSession } from "./session-sidebar-order";
import {
  createSessionSidebarSubscription,
  type SidebarPageRequest,
} from "./session-sidebar-subscription";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();

/** A workspace whose list is answered page by page, only when the test lets it. */
function workspace(count: number, pinned: number) {
  let clock = count;
  let created = count;
  const session = (n: number, pin: boolean): SidebarSession => ({
    factoryId: "factory",
    id: id(n),
    number: n,
    phaseStatus: "in_progress",
    pinnedAt: pin ? at(n) : null,
    title: `Session ${n}`,
    updatedAt: at(n),
  });
  let sessions = Array.from({ length: count }, (_, index) => session(index + 1, index < pinned));
  const answers: (() => void)[] = [];
  const recents = () => sessions.filter(({ pinnedAt }) => !pinnedAt).sort(compareRecent);
  return {
    answers,
    fetchPage: ({ cursor, limit }: SidebarPageRequest) => {
      const rest = recents().filter(
        (row) =>
          !cursor || compareRecent({ ...row, id: cursor.id, updatedAt: cursor.updatedAt }, row) < 0,
      );
      const size = Math.min(limit, 100);
      const page = {
        hasMore: rest.length > size,
        pinned: cursor ? [] : sessions.filter(({ pinnedAt }) => pinnedAt).sort(comparePinned),
        recent: rest.slice(0, size),
      };
      return new Promise<typeof page>((resolve) => answers.push(() => resolve(page)));
    },
    all: () => [...sessions].map((row) => row.id).sort(),
    change: {
      create: () => {
        clock += 1;
        created += 1;
        sessions = [...sessions, { ...session(created, false), updatedAt: at(clock) }];
      },
      rename: (pick: number) => {
        clock += 1;
        const target = sessions[pick % (sessions.length || 1)];
        sessions = sessions.map((row) =>
          row === target ? { ...row, title: "Renamed", updatedAt: at(clock) } : row,
        );
      },
      archive: (pick: number) => {
        const target = sessions[pick % (sessions.length || 1)];
        sessions = sessions.filter((row) => row !== target);
      },
    },
  };
}

const event = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("answer" as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("wait" as const) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constantFrom("create" as const, "rename" as const, "archive" as const),
      pick: fc.nat(400),
    }),
  },
);

// Fix: 11f758cc (#1343)
it("holds every session exactly once after any order of live updates and page loads while all are shown", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.integer({ min: 105, max: 330 }), fc.nat(104)),
      fc.nat(4),
      fc.array(event, { maxLength: 12 }),
      async (count, pinned, events) => {
        const server = workspace(count, pinned);
        const subscription = createSessionSidebarSubscription({
          config: null,
          fetchPage: server.fetchPage,
          online: () => true,
          workspaceId: "w",
          workspaceSlug: "acme",
        });
        const settle = async () => {
          for (let idle = 0; idle < 2; ) {
            await vi.advanceTimersByTimeAsync(1_100);
            if (server.answers.length) idle = 0;
            else idle += 1;
            server.answers.splice(0).forEach((answer) => answer());
          }
        };
        const stop = subscription.start();
        try {
          await settle();
          subscription.setShowAll(true);
          for (const next of [...events, { kind: "rename" as const, pick: 0 }]) {
            if (next.kind === "answer") server.answers.shift()?.();
            else if (next.kind !== "wait") {
              server.change[next.kind](next.pick);
              subscription.refresh();
            }
            await vi.advanceTimersByTimeAsync(next.kind === "wait" ? 1_100 : 0);
          }
          await settle();

          const { list, loadingMore, status } = subscription.getSnapshot();
          const shown = [...list!.pinned, ...list!.recent].map((row) => row.id).sort();
          expect({ count: shown.length, hasMore: list!.hasMore, loadingMore, status }).toEqual({
            count: server.all().length,
            hasMore: false,
            loadingMore: false,
            status: "ready",
          });
          expect(shown).toEqual(server.all());
        } finally {
          stop();
        }
      },
    ),
    { numRuns: 40 },
  );
});
