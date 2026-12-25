// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  benchmarkModelPriceUpdateSchema,
  type BenchmarkModelPrice,
  type BenchmarkModelPriceUpdate,
} from "@/lib/benchmark-model-prices/contracts";

import { buildFrontier, finishedSpecs, fixtureId } from "./benchmark-comparison.fixtures";
import { modelPriceRows } from "./benchmark-model-price-model";
import { BenchmarkModelPrices } from "./benchmark-model-prices";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const modelKey = "openai/model-small";

/** A revision whose rates and note no other revision shares. */
function price(revision: number, over: Partial<BenchmarkModelPrice> = {}): BenchmarkModelPrice {
  return {
    id: fixtureId(100 + revision),
    modelKey,
    revision,
    inputUsdPerMillion: `${revision}.25`,
    cachedInputUsdPerMillion: null,
    outputUsdPerMillion: `${revision}.75`,
    sourceNote: `Price list ${revision}`,
    createdBy: fixtureId(91),
    createdAt: "2026-12-02T09:00:00Z",
    ...over,
  };
}

function show(
  configurations: { priced: boolean }[],
  pinned: BenchmarkModelPrice | null,
  current: BenchmarkModelPrice | null,
) {
  const { items } = buildFrontier(
    configurations.map(({ priced }, index) => ({
      ...finishedSpecs[2],
      dominatedBy: undefined,
      status: "excluded",
      position: index + 1,
      canonicalModelKey: modelKey,
      pricedTrials: priced ? 12 : undefined,
      priceRevision: pinned && {
        id: pinned.id,
        revision: pinned.revision,
        createdAt: pinned.createdAt,
      },
    })),
  );
  const rows = modelPriceRows(
    items,
    new Map(current ? [[modelKey, current]] : []),
    new Map(pinned ? [[pinned.id, pinned]] : []),
  );
  render(
    <PortalRootProvider>
      <BenchmarkModelPrices canManage rows={rows} workspaceId={fixtureId(1)} />
    </PortalRootProvider>,
  );
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("model prices beside a comparison", () => {
  const revision = fc.integer({ min: 1, max: 40 });
  const configurations = fc.array(fc.record({ priced: fc.boolean() }), {
    minLength: 1,
    maxLength: 3,
  });

  // Fix: 759302ea (#1012)
  it("shows the pinned revision's own rates, the current price apart from them, and calls a price used only where it priced a cost", () => {
    fc.assert(
      fc.property(
        configurations,
        revision,
        fc.option(fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 3 })), { freq: 6 }),
        (configs, pinnedRevision, newer) => {
          const pinned = price(pinnedRevision);
          const current = newer === null ? null : price(pinnedRevision + newer);
          const used = configs.some(({ priced }) => priced);
          show(configs, pinned, current);
          try {
            const blocks = screen.getAllByRole("heading", { level: 4 }).map((heading) => ({
              label: heading.textContent,
              text: heading.parentElement!.textContent,
            }));
            const expected = [
              ...(newer === 0
                ? []
                : [{ label: `${used ? "Used" : "Pinned"} by this comparison`, price: pinned }]),
              ...(newer === null
                ? []
                : [
                    {
                      label:
                        newer === 0
                          ? `Current price, ${used ? "used" : "pinned"} here`
                          : "Current price, for future comparisons",
                      price: price(pinnedRevision + newer),
                    },
                  ]),
            ];
            expect(blocks.map(({ label }) => label)).toEqual(expected.map(({ label }) => label));
            expected.forEach(({ price: shown }, index) => {
              const { text } = blocks[index];
              expect(text).toContain(`Input$${shown.inputUsdPerMillion} per million tokens`);
              expect(text).toContain(`Output$${shown.outputUsdPerMillion} per million tokens`);
              expect(text).toContain(`Revision ${shown.revision}`);
            });
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

/** What becomes of one save: a peer may save first, the store may fail, the answer may be lost. */
const attempt = fc.record({
  peerSavesFirst: fc.boolean(),
  save: fc.constantFrom(
    "answered",
    "stored, answer lost",
    "stored, 502",
    "not stored, 500",
    "lost",
  ),
  failedReads: fc.nat({ max: 1 }),
});
type Attempt = typeof attempt extends fc.Arbitrary<infer Value> ? Value : never;

function storedFrom(update: BenchmarkModelPriceUpdate, revision: number) {
  return price(revision, {
    inputUsdPerMillion: update.inputUsdPerMillion,
    cachedInputUsdPerMillion: update.cachedInputUsdPerMillion,
    outputUsdPerMillion: update.outputUsdPerMillion,
    sourceNote: update.sourceNote,
  });
}

/** A compare-and-swap price store behind the unreliable connection an attempt describes. */
function priceServer(initial: BenchmarkModelPrice | null) {
  let stored = initial;
  let known = initial?.revision ?? 0;
  let plan: Attempt | null = null;
  let failedReads = 0;
  let unasked = 0;
  const saves: { sent: number; known: number; accepted: boolean }[] = [];
  const answer = () => Response.json({ price: stored, canManage: true });
  const handle = async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") {
      if (failedReads > 0) {
        failedReads -= 1;
        return Response.json({ error: "Down." }, { status: 500 });
      }
      known = stored?.revision ?? 0;
      return answer();
    }
    if (!plan) {
      unasked += 1;
      throw new Error("A save was sent while saving was paused");
    }
    const { save, peerSavesFirst } = plan;
    failedReads = plan.failedReads;
    plan = null;
    const update = benchmarkModelPriceUpdateSchema.parse(JSON.parse(String(init.body)));
    if (peerSavesFirst) stored = price((stored?.revision ?? 0) + 1);
    const accepted =
      update.expectedRevision === (stored?.revision ?? 0) && !/^(not|lost)/.test(save);
    saves.push({ sent: update.expectedRevision, known, accepted });
    if (save === "lost") throw new TypeError("Failed to fetch");
    if (save === "not stored, 500") return Response.json({ error: "Down." }, { status: 500 });
    if (accepted) stored = storedFrom(update, update.expectedRevision + 1);
    if (save === "stored, answer lost") throw new TypeError("Failed to fetch");
    if (save === "stored, 502") return new Response("Bad gateway", { status: 502 });
    return accepted ? answer() : Response.json({ error: "Changed." }, { status: 409 });
  };
  return { handle, saves, unasked: () => unasked, plan: (next: Attempt) => (plan = next) };
}

/** Waits until a save closed the editor or can be repeated, retrying a failed read of the price. */
async function settle() {
  await waitFor(() => {
    if (!screen.queryByRole("dialog")) return;
    const save = screen.getByRole("button", { name: "Save price" });
    const again = screen.queryByRole("button", { name: "Check again" });
    if (again) {
      expect(save).toHaveProperty("disabled", true);
      // A submit from the keyboard is refused as well.
      fireEvent.submit(save.closest("form")!);
      fireEvent.click(again);
    }
    expect(save).toHaveProperty("disabled", false);
  });
}

describe("model price editor", () => {
  // Fix: 759302ea (#1012)
  it("sends each save with the revision last read from the server, pauses saving while that read fails, and never repeats a save the read finds stored", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.integer({ min: 1, max: 5 }), { freq: 4 }),
        fc.array(attempt, { minLength: 2, maxLength: 4 }),
        async (startRevision, attempts) => {
          const initial = startRevision === null ? null : price(startRevision);
          const server = priceServer(initial);
          vi.stubGlobal("fetch", server.handle);
          show([{ priced: false }], null, initial);
          try {
            fireEvent.click(screen.getByRole("button", { name: /^(Enter|Update) price for/ }));
            const dialog = within(screen.getByRole("dialog"));
            for (const [name, value] of [
              ["Input", "61.5"],
              ["Output", "62.50"],
              ["Source note", "Contract rate"],
            ]) {
              fireEvent.change(dialog.getByRole("textbox", { name }), { target: { value } });
            }
            for (const next of attempts) {
              const save = screen.queryByRole("button", { name: "Save price" });
              if (!save) break;
              server.plan(next);
              const sent = server.saves.length;
              fireEvent.click(save);
              await waitFor(() => expect(server.saves).toHaveLength(sent + 1));
              await settle();
              const { accepted } = server.saves.at(-1)!;
              // A stored save closes the editor, however its answer was lost.
              expect(Boolean(screen.queryByRole("dialog"))).toBe(!accepted);
            }
            expect(server.unasked()).toBe(0);
            for (const { sent, known } of server.saves) expect(sent).toBe(known);
            expect(server.saves.filter(({ accepted }) => accepted).length).toBeLessThanOrEqual(1);
          } finally {
            cleanup();
          }
        },
      ),
      { endOnFailure: true, numRuns: 25 },
    );
  });
});
