// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  boardData,
  cardElement,
  cardElements,
  Database,
  databaseCards,
  FACTORY_ID,
  laneOf,
  newCard,
  openBoard,
  selectedStage,
  shownCards,
  shownCounts,
  stageKey,
  stagesOf,
  stageTabs,
} from "@/features/pipeline/pipeline-board.fixtures";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";
import type { PipelineDashboardCard } from "@/features/pipeline/types";
import { sessionDisplayStatus } from "@/features/sessions/display-status";
import { Constants } from "@/lib/supabase/database.types";

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
beforeAll(async () => {
  styleOf = await createClassStyler();
});
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("pipeline page invariants", () => {
  // Fix: 91622b9c (#339)
  it("shows a stage board that offers onboarding in its first-run state exactly when no session, archived or seen live, ever existed", async () => {
    const stages = stagesOf(2);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(false, false, true),
        fc.constantFrom(true, true, false),
        // Archiving nothing inserts instead, so many boards fill and empty out again.
        fc.array(
          fc.record({
            archive: fc.constantFrom(true, true, false),
            pick: fc.nat(),
            stage: fc.nat({ max: 1 }),
          }),
          { maxLength: 5, minLength: 2 },
        ),
        async (hadSession, offersOnboarding, events) => {
          const database = new Database(stages, 25, []);
          const board = await openBoard(
            boardData(
              stages.map((stage) => laneOf(stage, [])),
              { hasAnySession: hadSession, showCreationOnboarding: offersOnboarding },
            ),
          );
          try {
            const check = () => {
              const first = screen.queryByText("No sessions yet—ready to build?") !== null;
              const archived = screen.queryByText("Everything’s neatly archived") !== null;
              const plain = screen.queryByText("No unarchived sessions") !== null;
              const empty = databaseCards(database).length === 0;
              const everHeld = hadSession || database.sessions.size > 0;
              expect({ archived, first, plain }).toEqual({
                archived: empty && offersOnboarding && everHeld,
                first: empty && offersOnboarding && !everHeld,
                plain: empty && !offersOnboarding,
              });
            };
            check();
            for (const { archive, pick, stage } of events) {
              const active = databaseCards(database);
              await board.emit(
                "sessions",
                archive && active.length > 0
                  ? database.update(active[pick % active.length]!.id, { archived: true })
                  : database.insert(stages[stage]!),
              );
              check();
            }
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 16f26250 (#260)
  it("keeps focus on the same control of the only copy of a card through realtime moves to loaded lanes with room", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 4, min: 2 }),
        fc.array(fc.nat({ max: 3 }), { maxLength: 4, minLength: 4 }),
        fc.nat(),
        fc.nat({ max: 3 }),
        fc.array(
          fc.record({
            phaseStatus: fc.constantFrom(...Constants.public.Enums.pipeline_phase_status),
            step: fc.nat({ max: 3 }),
          }),
          { maxLength: 3, minLength: 1 },
        ),
        async (stageCount, counts, pick, control, moves) => {
          const stages = stagesOf(stageCount);
          const database = new Database(stages, 25, [
            1 + counts[0]!,
            ...counts.slice(1, stageCount),
          ]);
          const ids = [...database.sessions.keys()];
          const id = ids[pick % ids.length]!;
          database.update(id, {
            linearIssueId: "OP-1",
            linearIssueUrl: "https://linear.app/acme/issue/OP-1",
            pullRequests: [1, 2].map((number) => ({
              id: `pr-${number}`,
              pullRequestNumber: number,
              pullRequestUrl: `https://github.com/acme/repo/pull/${number}`,
            })),
          });
          const board = await openBoard(database.snapshot(), database.respond);
          try {
            const link = cardElement(id).querySelectorAll("a")[control]!;
            const href = link.href;
            link.focus();
            for (const { phaseStatus, step } of moves) {
              const from = stages.findIndex(
                (stage) => stage.id === database.sessions.get(id)!.currentStageId,
              );
              const target = stages[(from + step) % stageCount]!;
              await board.emit(
                "sessions",
                database.update(id, { currentStageId: target.id, phaseStatus }),
              );
              const focused = document.activeElement as HTMLAnchorElement;
              expect(focused.href).toBe(href);
              expect(focused.closest("[data-session-id]")).toBe(cardElement(id));
              expect(shownCards().filter((card) => card.id === id)).toEqual([
                { id, lane: stageKey(target), title: database.sessions.get(id)!.title },
              ]);
            }
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 12 },
    );
  });

  // Fix: d8e7bc13 (#337)
  it("isolates every board card, so the z-indexes inside it never compete with anything outside it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            linearIssueId: fc.option(fc.constantFrom("OP-1", "linear-id"), { nil: null }),
            linearIssueUrl: fc.option(fc.constant("https://linear.app/i"), { nil: null }),
            phaseStatus: fc.constantFrom(...Constants.public.Enums.pipeline_phase_status),
            pullRequests: fc.array(
              fc.nat({ max: 99 }).map((number) => ({
                id: `pr-${number}`,
                pullRequestNumber: number,
                pullRequestUrl: `https://github.com/acme/repo/pull/${number}`,
              })),
              { maxLength: 2 },
            ),
          }),
          { maxLength: 4, minLength: 1 },
        ),
        fc.boolean(),
        async (cards, aggregate) => {
          const factory = { id: FACTORY_ID, name: "Factory" };
          const [stage] = stagesOf(1);
          render(
            <OverlayProvider>
              <PipelinePageClient
                enableRealtime={false}
                initialData={boardData(
                  [
                    laneOf(
                      stage!,
                      cards.map((card, index) => newCard(index, stage!, card)),
                      { factory },
                    ),
                  ],
                  { aggregateFactories: aggregate, overviewFactories: [factory] },
                )}
              />
            </OverlayProvider>,
          );
          try {
            const wide = { coarsePointer: false, widthRem: 80 };
            expect(cardElements()).toHaveLength(cards.length);
            for (const element of cardElements()) {
              const layered = [...element.querySelectorAll("*")].filter((child) => {
                const classes = child.getAttribute("class") ?? "";
                return (
                  styleOf(classes, wide)["z-index"] ?? styleOf(classes, wide, "::after")["z-index"]
                );
              });
              expect(layered.length).toBeGreaterThan(0);
              expect(styleOf(element.className, wide).isolation).toBe("isolate");
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 8 },
    );
  });

  // Fix: 18431815 (#354)
  it("shows and summarizes every phase and latest run pair by its display status, as loaded and after a live run event", async () => {
    const phases = Constants.public.Enums.pipeline_phase_status;
    const runs = [null, ...Constants.public.Enums.agent_run_status];
    const [stage] = stagesOf(1);
    const cards = phases.flatMap((phaseStatus, phase) =>
      runs.map((latestRunStatus, run) =>
        newCard(phase * runs.length + run, stage!, {
          latestRunId: latestRunStatus && `run-${phase}-${run}`,
          latestRunStatus,
          phaseStatus,
        }),
      ),
    );
    const labels = {
      approved: "Approved",
      awaiting_review: "Awaiting review",
      in_progress: "In progress",
      rejected: "Changes requested",
    };
    const labelOf = ({ latestRunStatus, phaseStatus }: PipelineDashboardCard) => {
      if (latestRunStatus === "error") return "Failed";
      if (phaseStatus !== "rejected") return labels[phaseStatus];
      if (latestRunStatus === "canceled") return "Run stopped";
      return latestRunStatus === null || latestRunStatus === "success"
        ? "Changes requested"
        : "In progress";
    };
    const expectShown = () => {
      for (const card of cards)
        expect([
          card.phaseStatus,
          card.latestRunStatus,
          cardElement(card.id).querySelector(".ui-status")!.textContent,
        ]).toEqual([
          card.phaseStatus,
          card.latestRunStatus,
          expect.stringContaining(labelOf(card)),
        ]);
      const summary = document.querySelector("[data-pipeline-lane] header")!.textContent!;
      for (const label of [...Object.values(labels), "Failed", "Run stopped"]) {
        const count = cards.filter((card) => labelOf(card) === label).length;
        expect(summary).toContain(
          `${count} ${label === "Run stopped" ? "stopped run" : label.toLowerCase()}`,
        );
      }
    };

    let board = await openBoard(boardData([laneOf(stage!, cards)]));
    expectShown();
    await board.close();

    const before = cards.map((card) => ({ ...card, latestRunId: null, latestRunStatus: null }));
    board = await openBoard(boardData([laneOf(stage!, before)]));
    for (const { id, latestRunId, latestRunStatus } of cards)
      if (latestRunId) {
        const run = { id: latestRunId, session_id: id };
        await board.emit("agent_runs", { eventType: "INSERT", new: { ...run, status: "queued" } });
        await board.emit("agent_runs", {
          eventType: "UPDATE",
          new: { ...run, status: latestRunStatus },
        });
      }
    expectShown();
    await board.close();
    expect(cards.map((card) => sessionDisplayStatus(card) === "failed")).toEqual(
      cards.map((card) => card.latestRunStatus === "error"),
    );
  });

  // Fix: 5d1b88ed (#425)
  it.each([
    ["that all succeed", fc.constant(false)],
    ["that may fail", fc.boolean()],
  ])(
    "shows the pull requests of the lookup issued last for each session, for lookups %s in any order, and reloads the board exactly when that one fails",
    async (_name, fails) => {
      const [stage] = stagesOf(1);
      const cards = [1, 2].map((number) => newCard(number, stage!));
      const shownPullRequests = (id: string) =>
        [...cardElement(id).querySelectorAll("a")].slice(1).map((link) => link.textContent);
      await fc.assert(
        fc.asyncProperty(
          // Three lookups for two sessions always include a pair for the same one.
          fc.array(fc.record({ fails, session: fc.nat({ max: 1 }) }), {
            maxLength: 5,
            minLength: 3,
          }),
          fc.infiniteStream(fc.nat({ max: 1_000 })),
          async (issued, order) => {
            const board = await openBoard(boardData([laneOf(stage!, cards)]));
            try {
              for (const { session } of issued)
                await board.emit("session_pull_requests", {
                  eventType: "INSERT",
                  new: { session_id: cards[session]!.id },
                });
              const last = cards.map((_, session) =>
                issued.findLastIndex((lookup) => lookup.session === session),
              );
              const open = issued.map((_, index) => index);
              while (open.length > 0) {
                const [index] = open.splice(order.next().value! % open.length, 1);
                await act(async () => {
                  if (issued[index!]!.fails) board.lookups[index!]!.fail();
                  else
                    board.lookups[index!]!.resolve([
                      {
                        id: `pr-${index}`,
                        pull_request_number: index! + 1,
                        pull_request_url: `https://github.com/acme/repo/pull/${index! + 1}`,
                      },
                    ]);
                });
              }

              expect(cards.map(({ id }) => shownPullRequests(id))).toEqual(
                last.map((index) =>
                  index >= 0 && !issued[index]!.fails ? [`PR #${index + 1}`] : [],
                ),
              );
              await board.wait(1_000);
              expect(board.pending).toHaveLength(
                last.some((index) => index >= 0 && issued[index]!.fails) ? 1 : 0,
              );
            } finally {
              await board.close();
            }
          },
        ),
        { numRuns: 25 },
      );
    },
  );

  // Fix: 5d1b88ed (#425)
  it("ends a board reload with its own pull requests unless a later lookup answered, whatever the order they finish in", async () => {
    const [stage] = stagesOf(1);
    const pullRequest = (number: number) => ({
      id: `pr-${number}`,
      pullRequestNumber: number,
      pullRequestUrl: `https://github.com/acme/repo/pull/${number}`,
    });
    const card = newCard(1, stage!);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 3, min: 1 }),
        fc.constantFrom(0, 0, 1, 2),
        fc.infiniteStream(fc.nat({ max: 1_000 })),
        async (before, after, order) => {
          let answered = card;
          const board = await openBoard(boardData([laneOf(stage!, [card])]), () =>
            boardData([laneOf(stage!, [answered])]),
          );
          try {
            const lookUp = () =>
              board.emit("session_pull_requests", {
                eventType: "INSERT",
                new: { session_id: card.id },
              });
            for (let index = 0; index < before; index++) await lookUp();
            answered = { ...card, pullRequests: [pullRequest(99)] };
            await act(async () => window.dispatchEvent(new Event("online")));
            await board.wait(200);
            expect(board.pending).toHaveLength(1);
            for (let index = 0; index < after; index++) await lookUp();

            // The reload is step -1; the others are lookups in the order they were issued.
            const open = [-1, ...board.lookups.keys()];
            while (open.length > 0) {
              const [index] = open.splice(order.next().value! % open.length, 1);
              if (index === -1) await board.answer();
              else
                await act(async () =>
                  board.lookups[index!]!.resolve([
                    {
                      id: `pr-${index}`,
                      pull_request_number: index! + 1,
                      pull_request_url: `https://github.com/acme/repo/pull/${index! + 1}`,
                    },
                  ]),
                );
            }

            expect(
              [...cardElement(card.id).querySelectorAll("a")]
                .slice(1)
                .map((link) => link.textContent),
            ).toEqual([after > 0 ? `PR #${before + after}` : "PR #99"]);
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 4fb8bc38 (#660)
  it("keeps a live pull request on a card exactly when it has no repository or its repository belongs to the session's factory", async () => {
    const [stage] = stagesOf(1);
    const card = newCard(1, stage!);
    const factories = ["factory-1", "factory-2"] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...factories),
        fc.array(
          fc.constantFrom<"none" | "hidden" | (typeof factories)[number]>(
            "none",
            "hidden",
            ...factories,
          ),
          { maxLength: 5, minLength: 1 },
        ),
        async (sessionFactory, repositories) => {
          const board = await openBoard(boardData([laneOf(stage!, [card])]));
          try {
            await board.emit("session_pull_requests", {
              eventType: "INSERT",
              new: { session_id: card.id },
            });
            await act(async () =>
              board.lookups[0]!.resolve(
                repositories.map((repository, index) => ({
                  github_repositories:
                    repository === "none" || repository === "hidden"
                      ? null
                      : { factory_id: repository },
                  github_repository_id: repository === "none" ? null : `repository-${index}`,
                  id: `pr-${index}`,
                  pull_request_number: index + 1,
                  pull_request_url: `https://github.com/acme/repo/pull/${index + 1}`,
                  sessions: { factory_id: sessionFactory },
                })),
              ),
            );

            expect(
              [...cardElement(card.id).querySelectorAll("a")]
                .slice(1)
                .map((link) => link.textContent),
            ).toEqual(
              repositories.flatMap((repository, index) =>
                repository === "none" || repository === sessionFactory ? [`PR #${index + 1}`] : [],
              ),
            );
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 77aba72d (#827)
  it("never shows a Linear UUID on a card, with or without a link, and always shows a real issue key", () => {
    const issueId = fc.oneof(
      fc.uuid().map((id) => ({ id, isKey: false })),
      fc.uuid().map((id) => ({ id: id.toUpperCase(), isKey: false })),
      fc
        .tuple(fc.constantFrom("OP", "ANA", "e2e"), fc.integer({ max: 9_999, min: 1 }))
        .map(([team, number]) => ({ id: `${team}-${number}`, isKey: true })),
    );
    const [stage] = stagesOf(1);
    fc.assert(
      fc.property(
        fc.array(issueId, { maxLength: 4, minLength: 1 }),
        fc.boolean(),
        (issues, aggregate) => {
          const factory = { id: FACTORY_ID, name: "Factory" };
          const cards = issues.flatMap(({ id, isKey }, index) =>
            ["https://linear.app/issue", null].map((linearIssueUrl, linked) => ({
              card: newCard(index * 2 + linked, stage!, { linearIssueId: id, linearIssueUrl }),
              isKey,
            })),
          );
          const view = render(
            <OverlayProvider>
              <PipelinePageClient
                enableRealtime={false}
                initialData={boardData(
                  [
                    laneOf(
                      stage!,
                      cards.map(({ card }) => card),
                      { factory },
                    ),
                  ],
                  {
                    aggregateFactories: aggregate,
                    overviewFactories: [factory],
                  },
                )}
              />
            </OverlayProvider>,
          );
          try {
            for (const { card, isKey } of cards) {
              const element = cardElement(card.id);
              const labels = [element, ...element.querySelectorAll("[aria-label], [title]")]
                .flatMap((node) => [node.getAttribute("aria-label"), node.getAttribute("title")])
                .join(" ");
              const text = `${element.textContent} ${labels}`;
              expect(text).not.toMatch(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i);
              if (isKey) expect(text).toContain(card.linearIssueId);
            }
          } finally {
            view.unmount();
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  // Fix: 479a439d (#869)
  it("keeps the stage a person picked through every filtered refresh, whatever its session count", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 4, min: 2 }),
        fc.nat({ max: 3 }),
        fc.boolean(),
        fc.array(fc.array(fc.constantFrom(0, 0, 1, 2), { maxLength: 4, minLength: 4 }), {
          maxLength: 3,
          minLength: 2,
        }),
        async (stageCount, pick, byKeyboard, refreshes) => {
          const stages = stagesOf(stageCount);
          const lanes = (counts: number[]) =>
            stages.map((stage, index) =>
              laneOf(
                stage,
                Array.from({ length: counts[index]! }, (_, card) =>
                  newCard(index * 10 + card, stage),
                ),
              ),
            );
          let counts = [1, 1, 1, 1];
          const board = await openBoard(boardData(lanes(counts)), () => boardData(lanes(counts)));
          try {
            const picked = stageKey(stages[pick % stageCount]!);
            const tab = stageTabs().find((item) => item.dataset.pipelineStageTab === picked)!;
            if (byKeyboard && picked !== selectedStage()) {
              for (let step = 0; step < pick % stageCount; step++)
                fireEvent.keyDown(stageTabs()[step]!, { key: "ArrowRight" });
            } else fireEvent.click(tab);
            expect(selectedStage()).toBe(picked);

            for (const [index, next] of refreshes.entries()) {
              counts = next;
              fireEvent.change(screen.getByRole("searchbox"), {
                target: { value: `query ${index}` },
              });
              fireEvent.click(screen.getByRole("button", { name: "Search" }));
              await board.wait(1);
              expect(board.pending).toHaveLength(1);
              await board.answer();
              expect(shownCounts(stages)).toEqual(
                Object.fromEntries(stages.map((stage, lane) => [stageKey(stage), next[lane]])),
              );
              expect(selectedStage()).toBe(picked);
            }
          } finally {
            await board.close();
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});
