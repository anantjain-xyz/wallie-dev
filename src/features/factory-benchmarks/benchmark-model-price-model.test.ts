import { describe, expect, it } from "vitest";

import { formatUtcDate } from "@/components/insights/format";
import type { BenchmarkModelPrice } from "@/lib/benchmark-model-prices/contracts";

import { buildFrontier, finishedSpecs, fixtureId } from "./benchmark-comparison.fixtures";
import {
  costNote,
  costProvenanceLabel,
  hasUnavailableCost,
  modelPriceRows,
  modelPriceNeedsAttention,
  modelPriceStatusText,
  perMillion,
  pricedExplanation,
  routingDraftCostHint,
} from "./benchmark-model-price-model";

const pinned = { id: fixtureId(80), revision: 1, createdAt: "2026-12-01T09:00:00Z" };

function price(id: string, modelKey: string, revision = 1): BenchmarkModelPrice {
  return {
    id,
    modelKey,
    revision,
    inputUsdPerMillion: "2.5",
    cachedInputUsdPerMillion: null,
    outputUsdPerMillion: "10",
    sourceNote: "Provider price list",
    createdBy: fixtureId(81),
    createdAt: "2026-12-02T09:00:00Z",
  };
}

const frontier = buildFrontier([
  { ...finishedSpecs[0] },
  { ...finishedSpecs[1], pricedTrials: 12, pricedUsd: "3.6", priceRevision: pinned },
  { ...finishedSpecs[2], model: "model-small", pricedTrials: 12, priceRevision: pinned },
  {
    ...finishedSpecs[3],
    cost: null,
    unavailableCost: 12,
    exclusions: ["unavailable_cost"],
  },
]);

describe("cost provenance labels", () => {
  it("labels priced cost as priced and never as measured", () => {
    const [measured, priced, , unavailable] = frontier.items;
    expect(costProvenanceLabel(measured.cost)).toBe("Measured");
    expect(costProvenanceLabel(priced.cost)).toBe("Priced");
    expect(costProvenanceLabel(unavailable.cost)).toBeNull();
    expect(costNote(measured.cost)).toBe("Run plus scoring, all measured");
    expect(costNote(priced.cost)).toBe("Run plus scoring, run cost priced");
    expect(costNote(unavailable.cost)).toBe("Run plus scoring, not all measured");
  });

  it("explains priced cost with the date the pinned price was entered", () => {
    expect(pricedExplanation(pinned)).toBe(
      `Tokens measured in each trial × the price entered on ${formatUtcDate(pinned.createdAt)}.`,
    );
    expect(pricedExplanation(null)).toBe(
      "Tokens measured in each trial × the model price pinned to this comparison.",
    );
  });

  it("finds configurations without cost", () => {
    expect(hasUnavailableCost(frontier)).toBe(true);
    expect(hasUnavailableCost(buildFrontier(finishedSpecs))).toBe(false);
  });
});

describe("model price rows", () => {
  it("lists each exact model once with its pinned and current price", () => {
    const rows = modelPriceRows(
      frontier.items,
      new Map([
        ["openai/model-small", price(pinned.id, "openai/model-small")],
        ["openai/model-tiny", price(fixtureId(82), "openai/model-tiny")],
      ]),
    );
    expect(
      rows.map(({ modelKey, configurationCount, status, unavailableCount }) => ({
        modelKey,
        configurationCount,
        status,
        unavailableCount,
      })),
    ).toEqual([
      {
        modelKey: "openai/model-large",
        configurationCount: 1,
        status: "none",
        unavailableCount: 0,
      },
      {
        modelKey: "openai/model-small",
        configurationCount: 2,
        status: "pinned",
        unavailableCount: 0,
      },
      {
        modelKey: "openai/model-tiny",
        configurationCount: 1,
        status: "saved-after-freeze",
        unavailableCount: 1,
      },
    ]);
    expect(rows[1].pinned).toEqual(pinned);
    expect(rows[1].pricedCount).toBe(2);
    expect(modelPriceStatusText(rows[1])).toBe(
      `This comparison prices cost with the price entered on ${formatUtcDate(pinned.createdAt)}.`,
    );
  });

  it("keeps the pinned price when a newer one was saved", () => {
    const [, small] = modelPriceRows(
      frontier.items,
      new Map([["openai/model-small", price(fixtureId(83), "openai/model-small", 2)]]),
    );
    expect(small.status).toBe("pinned-newer-saved");
    expect(modelPriceStatusText(small)).toBe(
      `This comparison prices cost with the price entered on ${formatUtcDate(pinned.createdAt)}. The newer price applies to comparisons frozen after it was saved.`,
    );
  });

  it("skips configurations without an exact model key", () => {
    const items = buildFrontier([{ ...finishedSpecs[0], canonicalModelKey: null }]).items;
    expect(modelPriceRows(items, new Map())).toEqual([]);
  });

  it("says plainly what each state means, and asks for action only where cost is missing", () => {
    const [large, , tiny] = modelPriceRows(frontier.items, new Map());
    expect(modelPriceNeedsAttention(large)).toBe(false);
    expect(modelPriceStatusText(large)).toBe("No price entered. Cost here was measured.");
    expect(modelPriceNeedsAttention(tiny)).toBe(true);
    expect(modelPriceStatusText(tiny)).toBe(
      "No price entered, so cost stays unavailable where no dollars were measured.",
    );
    expect(modelPriceStatusText({ ...tiny, status: "saved-after-freeze" })).toMatch(
      /Freeze a new comparison to use it\.$/,
    );
    expect(modelPriceStatusText({ ...large, status: "saved-after-freeze" })).toBe(
      "This price was saved after the comparison was frozen. It applies to comparisons frozen from then on.",
    );
    const entered = formatUtcDate(pinned.createdAt);
    expect(modelPriceStatusText({ ...large, status: "pinned", pinned })).toBe(
      `This comparison pinned the price entered on ${entered}. Its cost was measured, so the price isn’t used.`,
    );
    expect(modelPriceStatusText({ ...tiny, status: "pinned", pinned })).toBe(
      `This comparison pinned the price entered on ${entered}, but cost is not available yet for some trials.`,
    );
  });

  it("does not blame token usage when the frontier cannot say why cost is missing", () => {
    // The frontier counts unavailable and pending cost per configuration but
    // does not say whether execution tokens or the scorer's cost is missing.
    const entered = formatUtcDate(pinned.createdAt);
    for (const counts of [
      { unavailableTrials: 12, pendingTrials: 0 },
      { unavailableTrials: 0, pendingTrials: 3 },
    ]) {
      const items = [frontier.items[3]].map((item) => ({
        ...item,
        priceRevision: pinned,
        cost: { ...item.cost, ...counts },
      }));
      const [row] = modelPriceRows(items, new Map());
      expect(row.status).toBe("pinned");
      expect(modelPriceStatusText(row)).toBe(
        `This comparison pinned the price entered on ${entered}, but cost is not available yet for some trials.`,
      );
      expect(modelPriceStatusText(row)).not.toMatch(/token usage/);
    }
  });

  it("carries the stored rates of the pinned revision, not the current ones", () => {
    const pinnedRates = { ...price(pinned.id, "openai/model-small"), inputUsdPerMillion: "1" };
    const current = price(fixtureId(83), "openai/model-small", 2);
    const [, small] = modelPriceRows(
      frontier.items,
      new Map([["openai/model-small", current]]),
      new Map([[pinned.id, pinnedRates]]),
    );
    expect(small.pinnedPrice).toEqual(pinnedRates);
    expect(small.current).toEqual(current);
    const [, unread] = modelPriceRows(frontier.items, new Map([["openai/model-small", current]]));
    expect(unread.pinnedPrice).toBeNull();
  });
});

describe("price text", () => {
  it("keeps every decimal the workspace entered", () => {
    expect(perMillion("0.125000")).toBe("$0.125000 per million tokens");
    expect(perMillion(null)).toBeNull();
  });

  it("points a failed routing draft at price entry only for missing cost", () => {
    expect(
      routingDraftCostHint(
        "The candidate needs measured or priced cost for all comparable trials.",
      ),
    ).toMatch(/^Enter a price for this model under Model prices/);
    expect(routingDraftCostHint("The priced mean cost exceeds the selected ceiling.")).toBeNull();
    expect(routingDraftCostHint("The capability qualification expired.")).toBeNull();
    expect(routingDraftCostHint(null)).toBeNull();
  });
});
