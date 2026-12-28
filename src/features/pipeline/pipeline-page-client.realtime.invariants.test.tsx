// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => {
  const router = { prefetch: vi.fn(), refresh: vi.fn(), replace: vi.fn() };
  return { useRouter: () => router, useSearchParams: () => null };
});
vi.mock("@/lib/supabase/browser", () => ({ createSupabaseBrowserClient: vi.fn() }));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    _client: unknown,
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => {};
  },
}));

import {
  applyChange,
  boardData,
  cardElement,
  changeOf,
  CHANGES,
  Database,
  databaseCards,
  FACTORY_ID,
  laneOf,
  newCard,
  openBoard,
  type Request,
  shownCards,
  shownCounts,
  stageKey,
  stagesOf,
} from "@/features/pipeline/pipeline-board.fixtures";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("pipeline page realtime invariants", () => {
  // Fix: eca37af3 (#922)
  it("groups the All factories Board by the most recently issued factory list that has arrived, in whatever order board and search reads finish", async () => {
    const names = ["factory-1", "factory-2", "factory-3"];
    const factoryStages = names.map((name) => stagesOf(1, name)[0]!);
    const overviewOf = (active: string[]) =>
      boardData(
        names.flatMap((id, index) =>
          active.includes(id)
            ? [
                laneOf(factoryStages[index]!, [newCard(index, factoryStages[index]!)], {
                  factory: { id, name: id },
                }),
              ]
            : [],
        ),
        {
          aggregateFactories: true,
          overviewFactories: names
            .filter((id) => active.includes(id))
            .map((id) => ({ id, name: id })),
        },
      );
    const activeFactories = fc.subarray(names, { minLength: 1 });
    const step = fc.oneof(
      {
        arbitrary: fc.record({ active: activeFactories, kind: fc.constant("change" as const) }),
        weight: 3,
      },
      { arbitrary: fc.record({ kind: fc.constant("refresh" as const) }), weight: 2 },
      { arbitrary: fc.record({ kind: fc.constant("search" as const) }), weight: 1 },
      {
        arbitrary: fc.record({ kind: fc.constant("finish" as const), pick: fc.nat({ max: 5 }) }),
        weight: 3,
      },
    );
    await fc.assert(
      fc.asyncProperty(
        activeFactories,
        activeFactories,
        activeFactories,
        fc.array(step, { maxLength: 5 }),
        fc.boolean(),
        async (initial, atSearch, atRefresh, steps, newestFirst) => {
          let active = initial;
          const issued: string[][] = [];
          const board = await openBoard(overviewOf(initial), () => {
            issued.push(active);
            return overviewOf(active);
          });
          // The board's own first read is answered while it opens.
          let newest = issued.length - 1;
          let search: string[] | null = null;
          const requests = new Map<Request, { factories: string[]; index: number }>();
          const track = () => {
            for (const request of board.pending)
              if (!requests.has(request)) {
                // Reads start one at a time, so an untracked request is the newest one issued.
                const index = issued.length - 1;
                requests.set(request, { factories: issued[index]!, index });
              }
          };
          let queries = 0;
          const perform = {
            change: (next: string[]) => {
              active = next;
            },
            finish: async (pick: number) => {
              const request = board.pending[pick % Math.max(board.pending.length, 1)];
              if (!request) return;
              const { factories, index } = requests.get(request)!;
              newest = Math.max(newest, index);
              if (request.url.includes("q=")) search = factories;
              await board.answer(board.pending.indexOf(request));
            },
            refresh: async () => {
              await act(async () => window.dispatchEvent(new Event("online")));
              await board.wait(200);
            },
            search: async () => {
              queries += 1;
              fireEvent.change(screen.getByRole("searchbox"), {
                target: { value: `query ${queries}` },
              });
              fireEvent.click(screen.getByRole("button", { name: "Search" }));
              await board.wait(1);
            },
          };
          const check = () => {
            track();
            const groups = issued[newest]!.filter((id) => !search || search.includes(id));
            expect(
              screen
                .getAllByRole("region")
                .map((region) => region.querySelector(":scope > header h2")?.textContent)
                .filter(Boolean),
            ).toEqual(names.filter((id) => groups.includes(id)));
            // Each factory in these reads holds one session.
            const total = screen
              .getByRole("status", { name: "Sessions search status" })
              .textContent!.match(/(\d+) matching/)?.[1];
            if (total) expect(Number(total)).toBe(groups.length);
          };
          try {
            check();
            // Always overlap a search read and a board read, then follow the generated steps.
            active = atSearch;
            await perform.search();
            check();
            active = atRefresh;
            await perform.refresh();
            check();
            for (const next of steps) {
              if (next.kind === "change") perform.change(next.active);
              else if (next.kind === "finish") await perform.finish(next.pick);
              else await perform[next.kind]();
              check();
            }
            while (board.pending.length > 0) {
              await perform.finish(newestFirst ? board.pending.length - 1 : 0);
              check();
            }
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  // Fix: 444b8fe2 (#248)
  it("moves a live card only into the lane of its own pipeline and stage, and reloads the board to find a lane it has not loaded", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 3, min: 1 }),
        fc.integer({ max: 3, min: 1 }),
        fc.integer({ max: 2, min: 1 }),
        fc.nat({ max: 5 }),
        fc.boolean(),
        fc.nat({ max: 5 }),
        async (defaultStages, pinnedStages, addedStages, from, isLoaded, to) => {
          const loaded = [...stagesOf(defaultStages), ...stagesOf(pinnedStages, "pipeline-b")];
          const added = stagesOf(addedStages, "pipeline-c");
          const database = new Database(
            [...loaded],
            25,
            loaded.map(() => 1),
          );
          const board = await openBoard(database.snapshot(), database.respond);
          try {
            database.stages.push(...added);
            const { id, title } = database.cardsIn(loaded[from % loaded.length]!)[0]!;
            const targets = isLoaded ? loaded : added;
            const target = targets[to % targets.length]!;
            const before = shownCards();
            await board.emit(
              "sessions",
              database.update(id, { currentStageId: target.id, pipelineId: target.pipelineId }),
            );
            const moved = { id, lane: stageKey(target), title };
            if (isLoaded) {
              expect(shownCards()).toContainEqual(moved);
              expect(shownCards()).toHaveLength(before.length);
            } else expect(shownCards()).toEqual(before);

            await board.wait(1_000);
            expect(board.pending).toHaveLength(isLoaded ? 0 : 1);
            await board.settle();
            expect(shownCards()).toContainEqual(moved);
            expect(shownCards()).toHaveLength(before.length);
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  // A workflow's repository validation is a session too, but the board leaves it out, and its row
  // looks like that of any other session an automation starts.
  it.each([
    { at: "an idle board", reading: false },
    { at: "a board that is being read", reading: true },
  ])(
    "adds a session that an automation started only once the server's board has it, on $at",
    async ({ reading }) => {
      const stages = stagesOf(2);
      const database = new Database(stages, 25, [1, 1]);
      const byAutomation = (payload: ReturnType<Database["insert"]>) => ({
        ...payload,
        new: { ...payload.new, creator_service_principal_id: "automation-1" },
      });
      const board = await openBoard(database.snapshot(), database.respond);
      try {
        const before = shownCards();
        if (reading) {
          await board.status("SUBSCRIBED");
          await board.wait(200);
          expect(board.pending).toHaveLength(1);
        }
        const validation = byAutomation(database.insert(stages[0]!));
        const running = byAutomation(database.update(validation.new.id, { title: "Validation" }));
        database.sessions.delete(validation.new.id);
        const requested = byAutomation(database.insert(stages[1]!));
        for (const change of [validation, running, requested]) {
          await board.emit("sessions", change);
          expect(shownCards()).toEqual(before);
        }
        while (board.pending.length > 0) await board.answer();
        expect(shownCards()).toEqual(before);

        await board.settle();
        const lane = stageKey(stages[1]!);
        const { id, title } = requested.new;
        expect(shownCards()).toHaveLength(before.length + 1);
        expect(shownCards()).toContainEqual({ id, lane, title });
        expect(shownCounts(stages)).toEqual(database.counts());

        // Once shown, its changes are live like those of any other card.
        await board.emit("sessions", byAutomation(database.update(id, { title: "Renamed" })));
        expect(shownCards()).toContainEqual({ id, lane, title: "Renamed" });
      } finally {
        await board.close();
      }
    },
  );

  it("keeps a card's pull request link and latest run through every move, also while its lane is too full to show it", async () => {
    const stages = stagesOf(3);
    const FULL = 1;
    const step = fc.oneof(
      fc.record({ kind: fc.constant("move" as const), stage: fc.nat({ max: 2 }) }),
      fc.record({ kind: fc.constant("pull request" as const), stage: fc.constant(FULL) }),
      fc.record({ kind: fc.constant("failed run" as const), stage: fc.constant(FULL) }),
      fc.record({ kind: fc.constant("new run" as const), stage: fc.constant(FULL) }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 4 }),
        fc.constantFrom(0, 2),
        async (steps, home) => {
          const database = new Database(stages, 25, [2, 25, 2]);
          const { id } = database.cardsIn(stages[0]!)[0]!;
          const pullRequest = (number: number) => ({
            id: `pr-${number}`,
            pullRequestNumber: number,
            pullRequestUrl: `https://github.com/acme/app/pull/${number}`,
          });
          let expected = { failed: false, link: pullRequest(1).pullRequestUrl };
          database.update(id, { pullRequests: [pullRequest(1)] });
          const board = await openBoard(database.snapshot(), database.respond);
          const move = async (stage: number) => {
            const { id: currentStageId, pipelineId } = stages[stage]!;
            await board.emit("sessions", database.update(id, { currentStageId, pipelineId }));
          };
          try {
            await move(FULL);
            expect(cardElement(id)).toBeNull();
            for (const [index, { kind, stage }] of steps.entries()) {
              if (kind === "move") await move(stage);
              else if (kind === "pull request") {
                const { pullRequestNumber, pullRequestUrl } = pullRequest(index + 2);
                await board.emit("session_pull_requests", {
                  eventType: "INSERT",
                  new: { session_id: id },
                });
                await act(async () =>
                  board.lookups.at(-1)!.resolve([
                    {
                      github_repository_id: null,
                      id: `pr-${pullRequestNumber}`,
                      pull_request_number: pullRequestNumber,
                      pull_request_url: pullRequestUrl,
                    },
                  ]),
                );
                expected = { ...expected, link: pullRequestUrl };
              } else {
                const status = kind === "failed run" ? "error" : "running";
                await board.emit("agent_runs", {
                  eventType: "INSERT",
                  new: { id: `run-${index}`, session_id: id, status },
                });
                expected = { ...expected, failed: status === "error" };
              }
            }
            await move(FULL);
            await move(home);
            // Nothing is being read again, so what the card shows now stays.
            expect(board.pending).toHaveLength(0);
            const card = cardElement(id);
            expect({
              failed: card.textContent!.includes("Failed"),
              link: card.querySelector('a[href*="/pull/"]')?.getAttribute("href"),
            }).toEqual(expected);
          } finally {
            await board.close();
          }
        },
      ),
      {
        examples: [
          [[], 2],
          [[{ kind: "pull request", stage: FULL }], 2],
          [[{ kind: "failed run", stage: FULL }], 0],
        ],
        numRuns: 15,
      },
    );
  });

  it("reads a filtered board again when a run is new, gone or changes status, but not for the activity updates each agent event sends", async () => {
    const database = new Database(stagesOf(1), 2, [5]);
    const { id } = database.cardsIn(stagesOf(1)[0]!)[0]!;
    const board = await openBoard(database.snapshot(), database.respond);
    // Answers every read that starts and returns how many of them were for the filtered board.
    const settle = async () => {
      let filtered = 0;
      await board.wait(300);
      while (board.pending.length > 0) {
        if (board.pending[0]!.url.includes("q=")) filtered += 1;
        await board.answer();
        await board.wait(300);
      }
      return filtered;
    };
    const run = (status: string, last_activity_at = 0) => ({
      id: "run-1",
      last_activity_at: new Date(last_activity_at).toISOString(),
      session_id: id,
      status,
    });
    const readsAfter = async (eventType: "INSERT" | "UPDATE" | "DELETE", status = "running") => {
      await board.emit("agent_runs", {
        eventType,
        new: eventType === "DELETE" ? {} : run(status),
        // Postgres sends only the primary key of the old row.
        old: { id: "run-1" },
      });
      return settle();
    };
    const readsAfterAgentEvents = async () => {
      let reads = 0;
      for (let event = 1; event <= 20; event++) {
        await board.emit("agent_runs", { eventType: "UPDATE", new: run("running", event) });
        reads += await settle();
      }
      return reads;
    };
    try {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "session" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      expect(await settle()).toBe(1);

      // The first update for a run this page has not heard of can be a status change.
      expect(await readsAfter("UPDATE")).toBe(1);
      expect(await readsAfterAgentEvents()).toBe(0);
      expect(await readsAfter("UPDATE", "error")).toBe(1);
      expect(await readsAfter("UPDATE")).toBe(1);
      expect(await readsAfter("DELETE")).toBe(1);
      expect(await readsAfter("INSERT")).toBe(1);
      expect(await readsAfterAgentEvents()).toBe(0);

      // A gap in live updates can hide a status change, so the next update counts as one.
      await act(async () => window.dispatchEvent(new Event("online")));
      expect(await settle()).toBe(1);
      expect(await readsAfter("UPDATE")).toBe(1);
      expect(await readsAfterAgentEvents()).toBe(0);

      // Nor do they drop the page that is loading.
      fireEvent.click(screen.getByRole("button", { name: /^Load more / }));
      expect(board.pending).toHaveLength(1);
      await board.emit("agent_runs", { eventType: "UPDATE", new: run("running", 21) });
      expect(await settle()).toBe(1);
      expect(shownCards()).toHaveLength(4);
    } finally {
      await board.close();
    }
  });

  it("reads a filtered board again on the next activity update after a read of it failed", async () => {
    const database = new Database(stagesOf(1), 2, [2]);
    const { id } = database.cardsIn(stagesOf(1)[0]!)[0]!;
    const board = await openBoard(database.snapshot(), database.respond);
    const emitRun = async (status: string) => {
      await board.emit("agent_runs", {
        eventType: "UPDATE",
        new: { id: "run-1", session_id: id, status },
      });
      await board.wait(300);
    };
    try {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "session" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      await board.settle();
      await emitRun("running");
      await board.settle();

      // The read for a status change fails, and so does its first retry.
      await emitRun("error");
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(board.pending).toHaveLength(1);
        await board.answer(0, 500);
        await board.wait(300);
        expect(screen.queryByText(/refresh matching sessions/)).not.toBeNull();
        await emitRun("error");
      }
      await board.settle();
      expect(screen.queryByText(/refresh matching sessions/)).toBeNull();

      await emitRun("error");
      expect(board.pending).toHaveLength(0);
    } finally {
      await board.close();
    }
  });

  // Fix: d5ba6e1f (#559). A factory's own board ignores deletes of sessions it has not loaded.
  it.each(CHANGES)(
    "converges to the database's lane counts and cards after realtime traffic that includes an unloaded session's %s, except for deletes on a one-factory board",
    async (kind) => {
      const stages = stagesOf(2);
      await fc.assert(
        fc.asyncProperty(
          kind === "delete" ? fc.constant(false) : fc.boolean(),
          fc.tuple(fc.integer({ max: 7, min: 5 }), fc.integer({ max: 6, min: 4 })),
          changeOf([kind], fc.constant(true)),
          fc.array(
            fc.oneof(
              { arbitrary: changeOf(CHANGES), weight: 3 },
              { arbitrary: fc.constantFrom("wait" as const, "answer" as const), weight: 1 },
            ),
            { maxLength: 6 },
          ),
          async (oneFactory, sizes, first, traffic) => {
            const database = new Database(stages, 3, sizes);
            // An archived session that no page has shown, so that it can be restored.
            database.update([...database.sessions.keys()][0]!, { archived: true });
            const board = await openBoard(
              { ...database.snapshot(), ...(oneFactory ? { factoryId: FACTORY_ID } : {}) },
              database.respond,
            );
            const expectConverged = async () => {
              await board.settle();
              expect(shownCounts(stages)).toEqual(database.counts());
              const current = databaseCards(database);
              for (const card of shownCards()) expect(current).toContainEqual(card);
            };
            try {
              expect(shownCounts(stages)).toEqual(database.counts());
              await board.emit(
                "sessions",
                // A move needs a session outside its target stage; the other stage always has one.
                (applyChange(database, first) ??
                  applyChange(database, { ...first, stage: first.stage + 1 }))!,
              );
              await expectConverged();
              for (const next of traffic) {
                if (next === "wait") await board.wait(1_000);
                else if (next === "answer") await board.answer();
                else if (!oneFactory || next.kind !== "delete") {
                  const payload = applyChange(database, next);
                  if (payload) await board.emit("sessions", payload);
                }
              }
              await expectConverged();
            } finally {
              await board.close();
            }
          },
        ),
        { numRuns: 8 },
      );
    },
  );

  // Fix: d5ba6e1f (#559)
  it("never shows a card in a lane or with a title the database no longer has when a page read before realtime changes arrives after them, except for deletes on a one-factory board", async () => {
    const stages = stagesOf(2);
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.integer({ max: 7, min: 4 }),
        fc.nat({ max: 3 }),
        fc.array(changeOf(["move", "delete", "archive", "edit"], fc.constant(true)), {
          maxLength: 3,
        }),
        async (oneFactory, planned, building, changes) => {
          const database = new Database(stages, 3, [planned, building]);
          const board = await openBoard(
            { ...database.snapshot(), ...(oneFactory ? { factoryId: FACTORY_ID } : {}) },
            database.respond,
          );
          try {
            const before = shownCards().length;
            fireEvent.click(screen.getByRole("button", { name: /^Load more .*stage-0 sessions$/ }));
            expect(board.pending).toHaveLength(1);
            let applied = 0;
            for (const change of changes) {
              if (oneFactory && change.kind === "delete") continue;
              const payload = applyChange(database, change);
              if (!payload) continue;
              applied += 1;
              await board.emit("sessions", payload);
            }
            await board.answer();

            const current = databaseCards(database);
            for (const card of shownCards()) expect(current).toContainEqual(card);
            if (applied === 0) expect(shownCards()).toHaveLength(before + Math.min(planned - 3, 3));
            await board.settle();
            expect(shownCounts(stages)).toEqual(database.counts());
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  describe("run and pull request changes while a page loads", () => {
    const stages = stagesOf(1);
    const loadMore = () =>
      fireEvent.click(screen.getByRole("button", { name: /^Load more .* sessions$/ }));
    const run = (id: string, sessionId: string, status: string) => ({
      id,
      session_id: sessionId,
      status,
    });
    const isFailed = (id: string) => cardElement(id).textContent!.includes("Failed");
    const linkOf = (id: string) =>
      cardElement(id).querySelector('a[href*="/pull/"]')?.getAttribute("href");
    const PULL_REQUEST = {
      id: "pr-1",
      pullRequestNumber: 1,
      pullRequestUrl: "https://github.com/acme/app/pull/1",
    };
    const pullRequestRow = {
      github_repository_id: null,
      id: PULL_REQUEST.id,
      pull_request_number: PULL_REQUEST.pullRequestNumber,
      pull_request_url: PULL_REQUEST.pullRequestUrl,
    };
    const openDatabase = async () => {
      const database = new Database(stages, 3, [9]);
      const cards = database.cardsIn(stages[0]!);
      for (const { id } of cards)
        Object.assign(database.sessions.get(id)!, {
          latestRunId: `run-${id}`,
          latestRunStatus: "running",
        });
      return { board: await openBoard(database.snapshot(), database.respond), cards, database };
    };

    it.each([
      { lookup: "before", read: "before" },
      { lookup: "after", read: "before" },
      { lookup: "before", read: "after" },
      { lookup: "after", read: "after" },
    ])(
      "keeps every page and shows the changes when the page was read $read them and the pull request lookup ends $lookup it lands",
      async ({ lookup, read }) => {
        const { board, cards, database } = await openDatabase();
        loadMore();
        await board.answer();
        const { id } = cards[6]!;
        const change = () =>
          Object.assign(database.sessions.get(id)!, {
            latestRunStatus: "error",
            pullRequests: [PULL_REQUEST],
          });
        if (read === "after") change();
        loadMore();
        if (read === "before") change();

        await board.emit("agent_runs", {
          eventType: "UPDATE",
          new: run("other-run", "session-of-another-factory", "running"),
        });
        await board.emit("agent_runs", { eventType: "UPDATE", new: run(`run-${id}`, id, "error") });
        await board.emit("session_pull_requests", { eventType: "INSERT", new: { session_id: id } });
        const finishLookup = () => act(async () => board.lookups.at(-1)!.resolve([pullRequestRow]));
        if (lookup === "before") await finishLookup();
        await board.answer();
        expect(isFailed(id)).toBe(true);
        if (lookup === "after") await finishLookup();

        const expectWholeBoard = () => {
          expect(shownCards()).toEqual(databaseCards(database));
          expect(isFailed(id)).toBe(true);
          expect(linkOf(id)).toBe(PULL_REQUEST.pullRequestUrl);
        };
        expectWholeBoard();
        await board.wait(1_100);
        expect(board.pending).toHaveLength(0);
        expectWholeBoard();
        await board.close();
      },
    );

    it("keeps a newer run when an older run of the same session changes after it", async () => {
      const { board, cards } = await openDatabase();
      const { id } = cards[3]!;
      loadMore();
      await board.emit("agent_runs", { eventType: "INSERT", new: run("run-new", id, "error") });
      await board.emit("agent_runs", {
        eventType: "UPDATE",
        new: run(`run-${id}`, id, "running"),
      });
      await board.answer();
      expect(isFailed(id)).toBe(true);
      await board.close();
    });

    it.each(["before", "after"])(
      "never shows a deleted run from a page read %s the delete",
      async (read) => {
        const { board, cards, database } = await openDatabase();
        const { id } = cards[3]!;
        const session = database.sessions.get(id)!;
        session.latestRunStatus = "error";
        const remove = () => Object.assign(session, { latestRunId: null, latestRunStatus: null });
        if (read === "after") remove();
        loadMore();
        if (read === "before") remove();
        // Postgres sends only the primary key of a deleted run.
        await board.emit("agent_runs", { eventType: "DELETE", new: {}, old: { id: `run-${id}` } });
        await board.answer();
        if (read === "before") {
          expect(cardElement(id)).toBeNull();
          await board.settle();
          loadMore();
          await board.answer();
        }
        expect(isFailed(id)).toBe(false);
        expect(shownCards()).toEqual(databaseCards(database).slice(0, 6));
        await board.close();
      },
    );

    it("keeps the page through the refresh a run change starts on a filtered board", async () => {
      const { board, cards, database } = await openDatabase();
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Title" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      await board.wait(1);
      await board.answer();
      loadMore();
      const { id } = cards[3]!;
      database.sessions.get(id)!.latestRunStatus = "error";
      await board.emit("agent_runs", { eventType: "UPDATE", new: run(`run-${id}`, id, "error") });
      await board.answer();
      const expectBothPages = () => {
        expect(shownCards()).toEqual(databaseCards(database).slice(0, 6));
        expect(isFailed(id)).toBe(true);
      };
      expectBothPages();
      await board.settle();
      expectBothPages();
      await board.close();
    });
  });

  // Fix: d5ba6e1f (#559)
  it("pages the workspace that is open, unaffected by a page still loading for the previous one", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 6, min: 4 }),
        fc.integer({ max: 6, min: 4 }),
        fc.constantFrom(false, false, true),
        async (firstSize, secondSize, lateFirst) => {
          const [first, second] = [
            new Database(stagesOf(1), 3, [firstSize]),
            new Database(stagesOf(1, "pipeline-b"), 3, [secondSize]),
          ];
          const board = await openBoard(first.snapshot(), (url, body) =>
            (url.includes("workspace-b") ? second : first).respond(url, body),
          );
          const loadMore = () =>
            fireEvent.click(screen.getByRole("button", { name: /^Load more .* sessions$/ }));
          try {
            loadMore();
            const [stale] = board.pending;
            await board.reopen({
              ...second.snapshot(),
              workspace: { id: "workspace-b", name: "Second", slug: "second" },
            });
            const loaded = databaseCards(second).slice(0, 3);
            expect(shownCards()).toEqual(loaded);
            if (lateFirst) await act(async () => stale!.answer());
            loadMore();
            expect(board.pending.filter((request) => request !== stale)).toHaveLength(1);
            await act(async () => board.pending.at(-1)!.answer());
            if (!lateFirst) await act(async () => stale!.answer());
            expect(shownCards()).toEqual(databaseCards(second));
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 5d1b88ed (#425)
  it("ends a gap in live updates with the server's board plus the changes seen since that board was requested, in lanes of one page", async () => {
    const stages = stagesOf(3);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("channel error", "resubscribed", "hidden tab", "offline"),
        fc.tuple(fc.nat({ max: 3 }), fc.nat({ max: 3 }), fc.integer({ max: 3, min: 1 })),
        fc.array(changeOf(CHANGES), { maxLength: 4, minLength: 1 }),
        fc.array(changeOf(CHANGES), { maxLength: 3 }),
        async (gap, sizes, missed, seen) => {
          const database = new Database(stages, 25, sizes);
          database.update(database.insert(stages[0]!).new.id, { archived: true });
          const board = await openBoard(database.snapshot(), database.respond);
          const visibility = vi.spyOn(document, "visibilityState", "get");
          const online = vi.spyOn(navigator, "onLine", "get");
          try {
            if (gap === "channel error") await board.status("CHANNEL_ERROR");
            if (gap === "hidden tab") {
              visibility.mockReturnValue("hidden");
              await act(async () => document.dispatchEvent(new Event("visibilitychange")));
            }
            if (gap === "offline") {
              online.mockReturnValue(false);
              await act(async () => window.dispatchEvent(new Event("offline")));
            }
            await board.wait(300);
            while (board.pending.length > 0) await board.answer();
            for (const change of missed) applyChange(database, change);

            visibility.mockReturnValue("visible");
            online.mockReturnValue(true);
            if (gap === "hidden tab")
              await act(async () => document.dispatchEvent(new Event("visibilitychange")));
            else if (gap === "offline") {
              await act(async () => window.dispatchEvent(new Event("online")));
              await board.wait(0);
              await board.status("SUBSCRIBED");
            } else await board.status("SUBSCRIBED");
            await board.wait(200);

            for (const change of seen) {
              const payload = applyChange(database, change);
              if (payload) await board.emit("sessions", payload);
            }
            while (board.pending.length > 0) await board.answer();

            expect(shownCounts(stages)).toEqual(database.counts());
            const byId = (left: { id: string }, right: { id: string }) =>
              left.id.localeCompare(right.id);
            expect(shownCards().sort(byId)).toEqual(databaseCards(database).sort(byId));
          } finally {
            visibility.mockRestore();
            online.mockRestore();
            await board.close();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
