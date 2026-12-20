import { z } from "zod";

/**
 * One model from the global OpenRouter catalog, as the pickers show it. Cached
 * metadata for display only: runs and the foreman never read these prices.
 * See docs/architecture/model-catalog.md.
 */
const providerModelCatalogEntrySchema = z.object({
  /** The OpenCode / Pi agent model id, `openrouter/<author>/<model>`. */
  id: z.string().min(1).max(220),
  name: z.string().max(200).nullable(),
  contextLength: z.number().int().positive().nullable(),
  /** USD per million prompt / completion tokens, or null when unpriced. */
  inputPerMillion: z.number().finite().nonnegative().nullable(),
  outputPerMillion: z.number().finite().nonnegative().nullable(),
  /** Endpoints accept `max_tokens`, prices are present, and the model is not denylisted. */
  foremanCapable: z.boolean(),
  /**
   * Endpoints accept `tools`, `tool_choice` and `max_tokens`, which every bot
   * request requires; `set_bot_model` accepts only such models.
   */
  toolCalling: z.boolean(),
  /** The latest refresh no longer listed this model. */
  delisted: z.boolean(),
});
export type ProviderModelCatalogEntry = z.infer<typeof providerModelCatalogEntrySchema>;

export const providerModelCatalogResponseSchema = z.object({
  models: z.array(providerModelCatalogEntrySchema).max(5000),
});

const pricingSchema = z
  .object({ prompt: z.string().optional(), completion: z.string().optional() })
  .nullable()
  .catch(null);

function perMillion(usdPerToken: string | undefined) {
  if (usdPerToken === undefined) return null;
  const value = Number(usdPerToken) * 1_000_000;
  // Round away binary noise such as 4.999999999 for $5.
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 1e6) / 1e6 : null;
}

/**
 * The `list_provider_model_catalog` RPC answer: one JSON array, so PostgREST's
 * `api.max_rows` cap on row sets cannot truncate the catalog.
 */
export const providerModelCatalogRowsSchema = z
  .array(
    z.object({
      model_id: z.string().min(1).max(220),
      name: z.string().max(200).nullable(),
      context_length: z.number().int().positive().nullable(),
      pricing: z.unknown(),
      foreman_capable: z.boolean(),
      // Absent from a database before the bot model migration.
      tool_calling: z.boolean().default(false),
      delisted: z.boolean(),
    }),
  )
  .max(5000);

/** Map one `list_provider_model_catalog` row to a picker entry. */
export function toProviderModelCatalogEntry(row: {
  model_id: string;
  name: string | null;
  context_length: number | null;
  pricing?: unknown;
  foreman_capable: boolean;
  tool_calling?: boolean;
  delisted: boolean;
}): ProviderModelCatalogEntry {
  const pricing = pricingSchema.parse(row.pricing);
  return {
    id: row.model_id,
    name: row.name,
    contextLength: row.context_length,
    inputPerMillion: perMillion(pricing?.prompt),
    outputPerMillion: perMillion(pricing?.completion),
    foremanCapable: row.foreman_capable,
    toolCalling: row.tool_calling ?? false,
    delisted: row.delisted,
  };
}

function formatUsd(value: number) {
  if (value >= 1) return `$${value.toFixed(2).replace(/\.00$/, "")}`;
  if (value >= 0.01) return `$${value.toFixed(2)}`;
  return `$${Number(value.toPrecision(2))}`;
}

/** "$5 / $25 per M tokens" or "Price unknown". */
export function formatModelPrice(entry: ProviderModelCatalogEntry) {
  if (entry.inputPerMillion === null || entry.outputPerMillion === null) return "Price unknown";
  if (entry.inputPerMillion === 0 && entry.outputPerMillion === 0) return "Free";
  return `${formatUsd(entry.inputPerMillion)} in / ${formatUsd(entry.outputPerMillion)} out per M`;
}

/** "1.05M context" / "200K context", or null. */
export function formatContextLength(tokens: number | null) {
  if (tokens === null) return null;
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M context`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K context`;
  return `${tokens} context`;
}
