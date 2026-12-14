import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { fetchRefusingRedirects } from "@/lib/http/refuse-redirects";
import type { Database } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;

/**
 * OpenRouter's public model list. It needs no key and lists prices and the
 * parameters each model's endpoints accept. About 1 MB in December 2026.
 */
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const responseMaxBytes = 8 * 1024 * 1024;
const fetchTimeoutMs = 30_000;
const maxModels = 5000;
const catalogProvider = "openrouter";

const segment = "[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?";
// One author and one model slug, the shape OpenCode and Pi accept as
// `openrouter/<author>/<model>`. `:` variants (`:free`, `:batch`) and moving
// `~` aliases are skipped: they are not one priceable model.
const openRouterId = new RegExp(`^${segment}/${segment}$`);

// USD per token (or per request) as OpenRouter publishes it: a plain decimal string.
const price = z.string().regex(/^\d{1,9}(?:\.\d{1,24})?$/);
const positiveInt = z.number().int().positive().max(2_147_483_647);
const optional = <T extends z.ZodType>(schema: T) => schema.nullish().catch(undefined);

const modelSchema = z.object({
  id: z.string().regex(openRouterId),
  canonical_slug: optional(z.string().min(1).max(200)),
  name: optional(z.string().min(1).max(200)),
  context_length: optional(positiveInt),
  top_provider: optional(z.object({ max_completion_tokens: optional(positiveInt) })),
  // Prices are all-or-nothing per field: a model with an unreadable prompt or
  // completion price is stored without pricing, so it is not foreman-capable.
  pricing: optional(
    z.object({
      prompt: price,
      completion: price,
      request: price.optional().catch(undefined),
      internal_reasoning: price.optional().catch(undefined),
    }),
  ),
  supported_parameters: optional(z.array(z.string().min(1).max(80)).max(64)),
});
const envelopeSchema = z.object({
  data: z
    .array(z.unknown())
    .min(1)
    .max(maxModels * 2),
});

type ProviderModelCatalogRow = {
  model_id: string;
  canonical_slug: string | null;
  name: string | null;
  context_length: number | null;
  max_completion_tokens: number | null;
  pricing: {
    prompt: string;
    completion: string;
    request?: string;
    internal_reasoning?: string;
  } | null;
  supported_parameters: string[];
};

/**
 * Validate OpenRouter's `/api/v1/models` answer into catalog rows. The envelope
 * must parse; individual entries that do not (a `:` variant, a moving alias, an
 * unexpected shape) are skipped rather than failing the whole refresh.
 */
export function readOpenRouterModels(data: unknown): ProviderModelCatalogRow[] | null {
  const envelope = envelopeSchema.safeParse(data);
  if (!envelope.success) return null;
  const rows = new Map<string, ProviderModelCatalogRow>();
  for (const entry of envelope.data.data) {
    const parsed = modelSchema.safeParse(entry);
    if (!parsed.success) continue;
    const model = parsed.data;
    const modelId = `openrouter/${model.id}`;
    if (rows.has(modelId)) continue;
    const pricing = model.pricing
      ? {
          prompt: model.pricing.prompt,
          completion: model.pricing.completion,
          ...(model.pricing.request ? { request: model.pricing.request } : {}),
          ...(model.pricing.internal_reasoning
            ? { internal_reasoning: model.pricing.internal_reasoning }
            : {}),
        }
      : null;
    rows.set(modelId, {
      model_id: modelId,
      canonical_slug: model.canonical_slug ?? null,
      name: model.name ?? null,
      context_length: model.context_length ?? null,
      max_completion_tokens: model.top_provider?.max_completion_tokens ?? null,
      pricing,
      supported_parameters: [...new Set(model.supported_parameters ?? [])],
    });
    if (rows.size >= maxModels) break;
  }
  return rows.size > 0 ? [...rows.values()] : null;
}

/** Read a JSON body of at most `maxBytes`, or null. */
async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const length = response.headers.get("content-length");
  if (
    !response.ok ||
    contentType !== "application/json" ||
    !response.body ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
  ) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

type ProviderModelCatalogRefreshResult =
  | { status: "skipped" }
  | { status: "failed"; reason: "fetch" | "invalid" }
  | { status: "refreshed"; listed: number; delisted: number };

/**
 * Refresh the global OpenRouter model catalog at most once every 12 hours.
 *
 * The database lease decides whether this runner fetches: the worker and
 * Cloudflare maintenance both call this each sweep, and only the runner that
 * claims a lease fetches. A failed fetch leaves the lease to expire; the next
 * claim waits 15 minutes.
 */
export async function refreshProviderModelCatalog(
  admin: AdminClient,
  options: { fetcher?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ProviderModelCatalogRefreshResult> {
  const claim = await admin.rpc("claim_provider_model_catalog_refresh", {
    p_provider: catalogProvider,
  });
  if (claim.error) throw new Error("Could not claim the model catalog refresh.");
  const leaseToken = claim.data;
  if (!leaseToken) return { status: "skipped" };

  const signal = AbortSignal.any([
    AbortSignal.timeout(fetchTimeoutMs),
    ...(options.signal ? [options.signal] : []),
  ]);
  let data: unknown;
  try {
    const response = await fetchRefusingRedirects(
      OPENROUTER_MODELS_URL,
      { headers: { accept: "application/json" }, cache: "no-store", signal },
      options.fetcher,
    );
    data = await readBoundedJson(response, responseMaxBytes);
  } catch {
    return { status: "failed", reason: "fetch" };
  }
  if (data === null) return { status: "failed", reason: "fetch" };
  const models = readOpenRouterModels(data);
  if (!models) return { status: "failed", reason: "invalid" };

  const refreshed = await admin.rpc("refresh_provider_model_catalog", {
    p_provider: catalogProvider,
    p_lease_token: leaseToken,
    p_models: models,
  });
  if (refreshed.error) throw new Error("Could not store the model catalog refresh.");
  const counts = z
    .object({ listed: z.number().int(), delisted: z.number().int() })
    .safeParse(refreshed.data);
  return {
    status: "refreshed",
    listed: counts.data?.listed ?? models.length,
    delisted: counts.data?.delisted ?? 0,
  };
}
