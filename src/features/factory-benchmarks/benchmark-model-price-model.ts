import { formatUtcDate } from "@/components/insights/format";
import type { BenchmarkModelPrice } from "@/lib/benchmark-model-prices/contracts";
import type {
  BenchmarkFrontier,
  BenchmarkFrontierCandidate,
} from "@/lib/factory-benchmarks/frontier-contracts";

/*
 * Plain-language helpers for priced benchmark cost. Priced cost is the tokens
 * measured in each trial times a workspace-entered price that was pinned when
 * the comparison was frozen. It is never presented as measured.
 */

export const MODEL_PRICES_ANCHOR = "model-prices";
export const MODEL_PRICES_HEADING = "model-prices-heading";

type Cost = BenchmarkFrontierCandidate["cost"];
type PriceRevision = NonNullable<BenchmarkFrontierCandidate["priceRevision"]>;

/** The short provenance label shown beside a cost, or null when there is none. */
export function costProvenanceLabel(cost: Cost) {
  if (cost.provenance === "priced") return "Priced";
  if (cost.provenance === "measured") return "Measured";
  return null;
}

/** "Tokens measured in each trial × the price entered on 3 Dec 2026." */
export function pricedExplanation(priceRevision: Pick<PriceRevision, "createdAt"> | null) {
  return priceRevision
    ? `Tokens measured in each trial × the price entered on ${formatUtcDate(priceRevision.createdAt)}.`
    : "Tokens measured in each trial × the model price pinned to this comparison.";
}

/** The note under a cost per trial figure. */
export function costNote(cost: Cost) {
  if (cost.estimatedTrials || cost.unavailableTrials) return "Run plus scoring, not all measured";
  if (cost.provenance === "priced") return "Run plus scoring, run cost priced";
  return "Run plus scoring, all measured";
}

/** Whether any configuration lacks cost only because no dollars were recorded. */
export function hasUnavailableCost(frontier: Pick<BenchmarkFrontier, "items">) {
  return frontier.items.some(({ exclusions }) => exclusions.includes("unavailable_cost"));
}

export type ModelPriceRow = {
  modelKey: string;
  /** Configurations on this page that use the model. */
  configurationCount: number;
  /** The price this comparison pinned when it was frozen, if any. */
  pinned: PriceRevision | null;
  /** The pinned revision's stored rates, when they were read. */
  pinnedPrice: BenchmarkModelPrice | null;
  /** The workspace's current price, if one has been entered. */
  current: BenchmarkModelPrice | null;
  /** Configurations of this model with cost unavailable. */
  unavailableCount: number;
  /** Configurations of this model whose cost is priced. */
  pricedCount: number;
  status: "pinned" | "pinned-newer-saved" | "saved-after-freeze" | "none";
};

/** One row per exact model key in the comparison, in the order they first appear. */
export function modelPriceRows(
  items: readonly BenchmarkFrontierCandidate[],
  currentPrices: ReadonlyMap<string, BenchmarkModelPrice>,
  /** Stored revisions pinned by these items, keyed by revision id. */
  pinnedPrices: ReadonlyMap<string, BenchmarkModelPrice> = new Map(),
): ModelPriceRow[] {
  const rows = new Map<string, ModelPriceRow>();
  for (const item of items) {
    if (!item.canonicalModelKey) continue;
    const row = rows.get(item.canonicalModelKey) ?? {
      modelKey: item.canonicalModelKey,
      configurationCount: 0,
      pinned: null,
      pinnedPrice: null,
      current: currentPrices.get(item.canonicalModelKey) ?? null,
      unavailableCount: 0,
      pricedCount: 0,
      status: "none" as const,
    };
    row.configurationCount += 1;
    row.pinned ??= item.priceRevision;
    if (item.exclusions.includes("unavailable_cost")) row.unavailableCount += 1;
    if (item.cost.pricedTrials > 0) row.pricedCount += 1;
    rows.set(item.canonicalModelKey, row);
  }
  return [...rows.values()].map((row) => ({
    ...row,
    pinnedPrice: (row.pinned && pinnedPrices.get(row.pinned.id)) ?? null,
    status: row.pinned
      ? row.current && row.current.id !== row.pinned.id
        ? "pinned-newer-saved"
        : "pinned"
      : row.current
        ? "saved-after-freeze"
        : "none",
  }));
}

/** Whether this model's cost is missing on this page and a reader should act. */
export function modelPriceNeedsAttention(row: Pick<ModelPriceRow, "unavailableCount">) {
  return row.unavailableCount > 0;
}

/** What a row's price means for this comparison, in plain sentences. */
export function modelPriceStatusText(row: ModelPriceRow) {
  const missing = modelPriceNeedsAttention(row);
  switch (row.status) {
    case "pinned":
    case "pinned-newer-saved": {
      const entered = formatUtcDate(row.pinned!.createdAt);
      const use = missing
        ? `This comparison pinned the price entered on ${entered}, but cost is not available yet for some trials.`
        : row.pricedCount
          ? `This comparison prices cost with the price entered on ${entered}.`
          : `This comparison pinned the price entered on ${entered}. Its cost was measured, so the price isn’t used.`;
      return row.status === "pinned"
        ? use
        : `${use} The newer price applies to comparisons frozen after it was saved.`;
    }
    case "saved-after-freeze":
      return missing
        ? "This price was saved after the comparison was frozen, so cost here stays unavailable. Freeze a new comparison to use it."
        : "This price was saved after the comparison was frozen. It applies to comparisons frozen from then on.";
    case "none":
      return missing
        ? "No price entered, so cost stays unavailable where no dollars were measured."
        : "No price entered. Cost here was measured.";
  }
}

/** USD per million tokens, keeping every decimal the workspace entered. */
export function perMillion(value: string | null) {
  return value === null ? null : `$${value} per million tokens`;
}

const costRejection = /needs measured or priced cost/i;

/** Extra guidance when Draft routing change fails for lack of cost. */
export function routingDraftCostHint(errorText: string | null | undefined) {
  return errorText && costRejection.test(errorText)
    ? "Enter a price for this model under Model prices, then freeze a new comparison to get priced cost."
    : null;
}
