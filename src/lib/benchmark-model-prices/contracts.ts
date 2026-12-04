import { z } from "zod";

/*
 * Workspace-entered model prices, in USD per million tokens. Prices travel as
 * exact decimal strings (at most six decimal places) and are never converted
 * to floating point on the server. A comparison pins the current price for each
 * candidate's canonical model key when it is frozen; later saves only affect
 * comparisons frozen afterwards.
 */

export const BENCHMARK_MODEL_PRICE_MAX_USD_PER_MILLION = 100_000;

const id = z.string().uuid().toLowerCase();

export const benchmarkModelKeySchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim(), "Model keys cannot start or end with spaces.");

/** A plain decimal string such as "2.5" or "0.125000". */
export const benchmarkModelPriceSchema = z
  .string()
  .trim()
  .regex(/^\d{1,6}(?:\.\d{1,6})?$/, "Enter a dollar amount with up to six decimal places.")
  .refine(
    (value) => Number(value) <= BENCHMARK_MODEL_PRICE_MAX_USD_PER_MILLION,
    `Enter at most $${BENCHMARK_MODEL_PRICE_MAX_USD_PER_MILLION.toLocaleString("en-US")} per million tokens.`,
  );

export const benchmarkModelPriceUpdateSchema = z.strictObject({
  modelKey: benchmarkModelKeySchema,
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  inputUsdPerMillion: benchmarkModelPriceSchema,
  cachedInputUsdPerMillion: benchmarkModelPriceSchema.nullable(),
  outputUsdPerMillion: benchmarkModelPriceSchema,
  sourceNote: z.string().trim().min(1, "Add where this price came from.").max(200),
});

export type BenchmarkModelPriceUpdate = z.infer<typeof benchmarkModelPriceUpdateSchema>;

export const benchmarkModelPriceQuerySchema = z.strictObject({ modelKey: benchmarkModelKeySchema });

const storedPrice = z.string().regex(/^\d+(?:\.\d+)?$/);

export const benchmarkModelPriceRecordSchema = z.strictObject({
  id,
  modelKey: benchmarkModelKeySchema,
  revision: z.number().int().positive(),
  inputUsdPerMillion: storedPrice,
  cachedInputUsdPerMillion: storedPrice.nullable(),
  outputUsdPerMillion: storedPrice,
  sourceNote: z.string(),
  createdBy: id,
  createdAt: z.string().datetime({ offset: true }),
});

export type BenchmarkModelPrice = z.infer<typeof benchmarkModelPriceRecordSchema>;

export const benchmarkModelPriceResponseSchema = z.strictObject({
  price: benchmarkModelPriceRecordSchema.nullable(),
  canManage: z.boolean(),
});

export type BenchmarkModelPriceResponse = z.infer<typeof benchmarkModelPriceResponseSchema>;

/** Columns selected with exact text casts so numerics never pass through a float. */
export const BENCHMARK_MODEL_PRICE_COLUMNS =
  "id,model_key,revision,input_usd_per_million::text,cached_input_usd_per_million::text,output_usd_per_million::text,source_note,created_by,created_at";

export type BenchmarkModelPriceRow = {
  id: string;
  model_key: string;
  revision: number;
  input_usd_per_million: string;
  cached_input_usd_per_million: string | null;
  output_usd_per_million: string;
  source_note: string;
  created_by: string;
  created_at: string;
};

export function mapBenchmarkModelPrice(row: BenchmarkModelPriceRow): BenchmarkModelPrice {
  return benchmarkModelPriceRecordSchema.parse({
    id: row.id,
    modelKey: row.model_key,
    revision: row.revision,
    inputUsdPerMillion: row.input_usd_per_million,
    cachedInputUsdPerMillion: row.cached_input_usd_per_million,
    outputUsdPerMillion: row.output_usd_per_million,
    sourceNote: row.source_note,
    createdBy: row.created_by,
    createdAt: row.created_at,
  });
}
